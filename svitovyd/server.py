"""svitovyd web UI — Flask API + static pages (svitovyd/webui, no build step).

Start:  svitovyd ui [--port 8097] [--map .svitovyd/map.txt] [--root FOLDER]

One map at a time: every request names the map file it is about. Maps are found under the
folder the UI was started in (any .svitovyd/*.txt that is a svitovyd map), remembered in
~/.svitovyd/maps.json once opened or built, and can be opened by path.

  GET  /api/maps                                        known maps
  POST /api/maps/open   {map}                           open a map by path (remembered)
  POST /api/stats       {map}                           files, defines, links by kind
  POST /api/layer       {map, prefix, kinds, min_links, per_node, highlight?}   one layer of the map
  POST /api/edge        {map, prefix, a, b, kinds}      what one link is made of
  POST /api/file        {map, file, kinds}              one file: defines, uses, used by
  POST /api/walk        {map, identifier, direction: trace|deps, depth, kinds}
  POST /api/find        {map, query}                    find's filter syntax
  POST /api/keywords    {map, k, kinds}                 most referred-to identifiers
  POST /api/extract     {map, text, mode: exact|fuzzy|like}   identifiers of a text that exist in the code
  POST /api/keyword_index {map}                         build keyword.txt next to the map
  POST /api/sym         {map, k, kinds}                 asymmetry and cohesion
  POST /api/idiff       {map, prev}                     drift between two snapshots
  POST /api/index       {folder, depth, name}           build .svitovyd/<name>/map.txt  -> {job}
  GET  /api/jobs/<id>                                   {status, log, error, map}
  GET  /api/download?map=&what=map|keywords
"""
from __future__ import annotations

import json
import os
import threading
import traceback
import uuid
from pathlib import Path
from urllib.parse import quote

from flask import Flask, jsonify, request, send_file, send_from_directory

from . import graph as G
from . import transfer
from .netguard import Guard

UI_DIR = Path(__file__).parent / "webui"
HOME = Path.home() / ".svitovyd"
REGISTRY = HOME / "maps.json"
SKIP = {".git", "node_modules", "venv", ".venv", "__pycache__", "build", "dist", "target", ".idea"}

_start = None          # the folder the UI was started in
_jobs = {}


def _read_registry() -> list:
    try:
        return [m for m in json.loads(REGISTRY.read_text(encoding="utf-8")) if isinstance(m, str)]
    except (OSError, ValueError):
        return []


def _remember(map_path: str):
    p = os.path.abspath(map_path)
    known = [m for m in _read_registry() if os.path.abspath(m) != p]
    HOME.mkdir(parents=True, exist_ok=True)
    REGISTRY.write_text(json.dumps([p] + known[:49], indent=1), encoding="utf-8")


def _is_map(path) -> bool:
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.readline().startswith("# svitovyd map")
    except OSError:
        return False


def _discover(start, max_depth=4) -> list:
    found = []
    if not start or not os.path.isdir(start):
        return found
    base = len(Path(start).parts)
    for dirpath, dirnames, _ in os.walk(start):
        if len(Path(dirpath).parts) - base >= max_depth:
            dirnames[:] = []
        dirnames[:] = [d for d in dirnames if d == ".svitovyd" or (d not in SKIP and not d.startswith("."))]
        if os.path.basename(dirpath) == ".svitovyd":
            # a project's own map (.svitovyd/map.txt) and the projects kept here (.svitovyd/<name>/map.txt)
            for sub_dir in [dirpath] + [os.path.join(dirpath, d) for d in sorted(dirnames)]:
                for f in sorted(os.listdir(sub_dir)):
                    p = os.path.join(sub_dir, f)
                    if f.endswith(".txt") and f != "keyword.txt" and _is_map(p):
                        found.append(p)
            dirnames[:] = []
    return found


def _describe(p):
    root = ""
    try:
        with open(p, encoding="utf-8", errors="replace") as f:
            head = f.readline()
        root = head.split("—", 1)[-1].strip().rsplit("  depth:", 1)[0].strip()
    except OSError:
        pass
    st = os.stat(p)
    parent = os.path.dirname(os.path.abspath(p))
    if os.path.basename(parent) != ".svitovyd" and os.path.basename(os.path.dirname(parent)) == ".svitovyd":
        name = os.path.basename(parent)                    # .svitovyd/<name>/map.txt: a project kept by name
    else:
        name = os.path.basename(root.rstrip("\\/")) or os.path.basename(os.path.dirname(parent))
    return {"map": os.path.abspath(p), "root": root, "name": name, "file": os.path.basename(p),
            "size": st.st_size, "mtime": int(st.st_mtime),
            "keywords": os.path.isfile(os.path.join(os.path.dirname(p), "keyword.txt"))}


def _map_arg(b):
    m = (b.get("map") or "").strip()
    if not m:
        raise ValueError("choose a map first")
    if not os.path.isfile(m):
        raise FileNotFoundError(f"map not found: {m}")
    if not _is_map(m):                                # only svitovyd maps are read or sent, never other files
        raise ValueError(f"not a svitovyd map: {m}")
    return G.load(m)


def _start_job(fn):
    jid = uuid.uuid4().hex[:12]
    job = {"status": "running", "log": [], "error": "", "map": ""}
    _jobs[jid] = job

    def run():
        try:
            fn(job)
            job["status"] = "done"
        except Exception as e:
            job["status"] = "error"
            job["error"] = f"{type(e).__name__}: {e}"
            job["log"].append(traceback.format_exc())

    threading.Thread(target=run, daemon=True).start()
    return jid


def create_app():
    app = Flask(__name__, static_folder=None)
    Guard("svitovyd", lambda: HOME).install(app)    # password + network warning

    @app.errorhandler(ValueError)
    @app.errorhandler(FileNotFoundError)
    def _bad(e):
        return jsonify({"error": str(e)}), 400

    @app.get("/")
    def index():
        return send_from_directory(UI_DIR, "index.html")

    @app.get("/ui/<path:name>")
    def ui(name):
        return send_from_directory(UI_DIR, name)

    @app.get("/api/maps")
    def maps():
        seen, out = set(), []
        for p in _read_registry() + _discover(_start):
            a = os.path.abspath(p)
            if a not in seen and os.path.isfile(a):
                seen.add(a)
                out.append(_describe(a))
        return jsonify({"maps": out, "start": str(_start or "")})

    @app.post("/api/maps/open")
    def open_map():
        b = request.get_json(silent=True) or {}
        p = (b.get("map") or "").strip().strip('"')
        if os.path.isdir(p):
            from .layout import find_map
            p = find_map(p) or os.path.join(p, ".svitovyd", "<name>", "map.txt")
        if not os.path.isfile(p) or not _is_map(p):
            raise ValueError(f"not a svitovyd map: {p}")
        _remember(p)
        return jsonify(_describe(p))

    @app.post("/api/stats")
    def stats():
        return jsonify(_map_arg(request.get_json(silent=True) or {}).stats())

    @app.post("/api/layer")
    def layer():
        b = request.get_json(silent=True) or {}
        return jsonify(G.layer(_map_arg(b), b.get("prefix") or "", b.get("kinds"),
                               max(1, int(b.get("min_links", 1))), max(1, min(30, int(b.get("per_node", 6)))),
                               b.get("highlight") or None))

    @app.post("/api/edge")
    def edge():
        b = request.get_json(silent=True) or {}
        return jsonify(G.edge(_map_arg(b), b.get("prefix") or "", b.get("a") or "", b.get("b") or "", b.get("kinds")))

    @app.post("/api/file")
    def file():
        b = request.get_json(silent=True) or {}
        return jsonify(G.file_info(_map_arg(b), b.get("file") or "", b.get("kinds")))

    @app.post("/api/walk")
    def walk():
        b = request.get_json(silent=True) or {}
        ident = (b.get("identifier") or "").strip()
        if not ident:
            raise ValueError("name an identifier or a file")
        direction = "deps" if b.get("direction") == "deps" else "trace"
        return jsonify(G.walk(_map_arg(b), ident, direction, max(1, min(16, int(b.get("depth", 8)))), b.get("kinds")))

    @app.post("/api/find")
    def find():
        b = request.get_json(silent=True) or {}
        q = (b.get("query") or "").strip()
        if not q:
            raise ValueError("type a filter: a part of a file name, \\term for content, !term to exclude")
        return jsonify(G.find(_map_arg(b), q))

    @app.post("/api/search")
    def search():
        """A task text -> the files that define what it names: its words become identifiers through
        the map (keyword extract), the identifiers lead to the files defining them. The map only."""
        b = request.get_json(silent=True) or {}
        text = (b.get("text") or "").strip()
        if not text:
            raise ValueError("paste a task: its title and description")
        return jsonify(G.files_for_text(_map_arg(b), text, max(1, min(200, int(b.get("top", 20))))))

    @app.post("/api/keywords")
    def keywords():
        b = request.get_json(silent=True) or {}
        return jsonify(G.keywords(_map_arg(b), max(1, min(500, int(b.get("k", 50)))), b.get("kinds")))

    @app.post("/api/keyword_index")
    def keyword_index():
        from .query import keyword_index as build
        idx = _map_arg(request.get_json(silent=True) or {})
        path, n = build(idx.path)
        return jsonify({"keywords": path, "count": n})

    @app.post("/api/extract")
    def extract():
        from .query import keyword_extract
        b = request.get_json(silent=True) or {}
        idx = _map_arg(b)
        text = (b.get("text") or "").strip()
        if not text:
            raise ValueError("paste a task or any text")
        if not os.path.isfile(os.path.join(os.path.dirname(idx.path), "keyword.txt")):
            raise ValueError("no keyword.txt next to this map yet — build the keyword index first")
        mode = b.get("mode")
        out = keyword_extract(idx.path, text, fuzzy=mode == "fuzzy", like=mode == "like",
                              show_counts=True, show_origin=True, sort_count=True)
        items = []
        for line in out.splitlines():
            if line.startswith("("):
                continue
            label, _, files = line.partition(" -> ")
            name, _, cnt = label.rpartition("(")
            items.append({"name": name or label, "count": int(cnt.rstrip(")")) if cnt.rstrip(")").isdigit() else None,
                          "files": [G.norm(f) for f in files.split(", ") if f][:8]})
        return jsonify({"items": items, "mode": mode or "exact"})

    @app.post("/api/sym")
    def sym():
        b = request.get_json(silent=True) or {}
        return jsonify(G.sym(_map_arg(b), max(1, min(50, int(b.get("k", 10)))), b.get("kinds")))

    @app.post("/api/idiff")
    def idiff():
        b = request.get_json(silent=True) or {}
        curr = _map_arg(b)
        prev = (b.get("prev") or "").strip().strip('"')
        if not prev or not os.path.isfile(prev) or not _is_map(prev):
            raise ValueError("give the path of the earlier map (a copy of map.txt made before the change)")
        return jsonify(G.idiff(G.load(prev), curr))

    @app.post("/api/index")
    def build():
        from .indexer import build_map
        b = request.get_json(silent=True) or {}
        folder = os.path.abspath((b.get("folder") or "").strip().strip('"') or (_start or "."))
        if not os.path.isdir(folder):
            raise ValueError(f"not a folder: {folder}")
        depth = max(2, min(3, int(b.get("depth", 2))))
        from .layout import map_path
        out = map_path(folder, (b.get("name") or "").strip() or None)     # <folder>/.svitovyd/<name>/map.txt

        def run(job):
            job["log"].append(f"scanning {folder} (depth {depth}) …")
            os.makedirs(os.path.dirname(out), exist_ok=True)
            text = build_map(folder, depth, map_path=out)
            with open(out, "w", encoding="utf-8") as f:
                f.write(text)
            _remember(out)
            job["map"] = out
            job["log"].append(f"map written: {out}")
        return jsonify({"job": _start_job(run)})

    @app.get("/api/jobs/<jid>")
    def job(jid):
        j = _jobs.get(jid)
        if not j:
            raise ValueError("unknown job")
        return jsonify(j)

    @app.get("/api/download")
    def download():
        idx = _map_arg({"map": request.args.get("map", "")})
        if request.args.get("what") == "keywords":
            p = os.path.join(os.path.dirname(idx.path), "keyword.txt")
            if not os.path.isfile(p):
                raise ValueError("no keyword.txt yet")
            return send_file(p, as_attachment=True, download_name="keyword.txt")
        if request.args.get("what") == "zip":                  # the Export tab: map + keyword.txt
            d = _describe(idx.path)
            kw = os.path.join(os.path.dirname(idx.path), "keyword.txt")
            import io, zipfile
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
                zf.write(idx.path, arcname=f"{d['name']}/map.txt")
                if os.path.isfile(kw):
                    zf.write(kw, arcname=f"{d['name']}/keyword.txt")
            buf.seek(0)
            return send_file(buf, as_attachment=True, download_name=f"{d['name']}.svitovyd.zip",
                             mimetype="application/zip")
        return send_file(idx.path, as_attachment=True, download_name=os.path.basename(idx.path))

    # ── Export tab (transfer.py): maps to download; a zip (or a bare map) into <start>/<name>/.svitovyd
    def _known_maps():
        seen, out = set(), []
        for p in _read_registry() + _discover(_start):
            a = os.path.abspath(p)
            if a not in seen and os.path.isfile(a) and _is_map(a):
                seen.add(a)
                out.append(_describe(a))
        return out

    def _transfer_list():
        items = [{"label": m["name"], "detail": f"{m['size'] // 1024} KB" + (" + keywords" if m["keywords"] else "")
                  + f" · {m['map']}", "url": f"/api/download?what=zip&map={quote(m['map'])}"} for m in _known_maps()]
        return {"items": items, "accept": ".zip,.txt",
                "targets": [{"value": "start", "label": f"{_start}{os.sep}.svitovyd{os.sep}<name>"}]}

    def _transfer_import(data, filename, target, name):
        if not _start:
            raise ValueError("the UI has no start folder")
        if data[:2] == b"PK":
            top = transfer.top_folder(data)
            if not top:
                raise ValueError("the zip should hold one map folder (as Export makes it)")
            name = transfer.safe_name(name or top, "project name")
            dest = Path(transfer.inside(_start, os.path.join(".svitovyd", name)))      # <start>/.svitovyd/<name>
            transfer.unpack(data, dest, strip_top=top, require=("map.txt",))
        else:                                                  # a bare map.txt
            if not data.startswith(b"# svitovyd map"):
                raise ValueError("neither a zip nor a svitovyd map")
            name = transfer.safe_name(name or Path(filename).stem, "project name")
            dest = Path(transfer.inside(_start, os.path.join(".svitovyd", name)))
            if dest.exists():
                raise ValueError(f"already exists, nothing overwritten: {dest}")
            dest.mkdir(parents=True)
            (dest / "map.txt").write_bytes(data)
        mp = dest / "map.txt"
        if not _is_map(mp):
            import shutil
            shutil.rmtree(dest, ignore_errors=True)
            raise ValueError("the map.txt in the zip is not a svitovyd map")
        _remember(str(mp))
        return {"path": str(mp)}

    transfer.install(app, "svitovyd", _transfer_list, _transfer_import)
    return app


def serve(host=None, port=8097, map_path=None, start=None):
    """host: --bind; None = "bind" in ~/.svitovyd/config.json, else 127.0.0.1."""
    global _start
    host = Guard("svitovyd", lambda: HOME).bind(host)
    _start = os.path.abspath(start or os.getcwd())
    if map_path and os.path.isfile(map_path) and _is_map(map_path):
        _remember(map_path)
    from waitress import serve as waitress_serve
    print(f"svitovyd UI: http://{'127.0.0.1' if host in ('0.0.0.0', '') else host}:{port}/")
    app = create_app()
    app.config["NETGUARD_BIND"] = host
    Guard("svitovyd", lambda: HOME).startup_note(host, port)
    waitress_serve(app, host=host, port=port, threads=8)
