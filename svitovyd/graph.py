"""svitovyd.graph — the map file as data, for the web UI.

query.py answers the CLI and the MCP server with rendered text; this module answers the same
questions with structures a page can draw: a layered map of folders and the links between
them, one file with what it defines and who it talks to, trace/deps as trees with the kind of
every step.

A link of the map is "file A refers to names defined in file B", and each name has kinds:
  import  A imports B          call  A calls a function of B
  ref     A refers to a name     expr  a word of A equals a name of B (weak, often a common word)
`kinds` everywhere selects the links that count: a link counts if any of its names has a
selected kind. The default leaves expr out — in a large map most links are expr only.
"""
from __future__ import annotations

import math
import os
import re
import threading
from collections import Counter, defaultdict

from .query import parse_map

KINDS = ("import", "call", "ref", "expr")
STRONG = ("import", "call", "ref")
OWN_FILES_MAX = 40          # a folder with more files than this shows them as one "(own files)" node

# source-layout folders are passed through: sonar-core/src/main/java/org -> the layer opens at org
LAYOUT = {"src", "source", "sources", "main", "test", "tests", "it", "lib", "java", "kotlin", "scala",
          "resources", "js", "ts", "app", "pkg", "internal", "include"}


def norm(path: str) -> str:
    return path.replace("\\", "/").strip()


def _kinds_of(kind: str) -> set:
    return set(kind.split(","))


class MapIndex:
    """One parsed map with paths normalised to '/': files, defines, links both ways."""

    def __init__(self, map_path: str):
        self.path = os.path.abspath(map_path)
        self.mtime = os.path.getmtime(self.path)
        defines, links = parse_map(self.path)
        self.root = ""
        with open(self.path, encoding="utf-8", errors="replace") as f:
            head = f.readline()
        if head.startswith("# svitovyd map"):
            self.root = head.split("—", 1)[-1].strip().rsplit("  depth:", 1)[0].strip()
        self.defines = {norm(f): d for f, d in defines.items()}
        # out[a][b] = {name: set(kinds)}
        self.out = {}
        self.inc = defaultdict(dict)
        for a, targets in links.items():
            a = norm(a)
            row = {}
            for b, refs in targets.items():
                b = norm(b)
                row[b] = {n: _kinds_of(k) for n, k in refs.items()}
                self.inc[b][a] = row[b]
            self.out[a] = row
        self.files = sorted(set(self.defines) | set(self.out) | set(self.inc))
        self.def_where = defaultdict(list)          # name -> [file]
        for f, d in self.defines.items():
            for n in d:
                self.def_where[n].append(f)

    def link_kinds(self, a, b) -> set:
        refs = self.out.get(a, {}).get(b, {})
        return set().union(*refs.values()) if refs else set()

    def counts(self, a, b, kinds) -> bool:
        return bool(self.link_kinds(a, b) & kinds)

    def stats(self):
        kinds = Counter()
        n = 0
        for a, row in self.out.items():
            for b, refs in row.items():
                n += 1
                for k in set().union(*refs.values()):
                    kinds[k] += 1
        return {"files": len(self.files), "defines": sum(len(d) for d in self.defines.values()),
                "links": n, "kinds": dict(kinds), "root": self.root, "map": self.path}


_cache = {}
_lock = threading.Lock()


def load(map_path: str) -> MapIndex:
    """The index of a map file, parsed once and kept until the file changes."""
    key = os.path.abspath(map_path)
    if not os.path.isfile(key):
        raise FileNotFoundError(f"map not found: {map_path}")
    mtime = os.path.getmtime(key)
    with _lock:
        hit = _cache.get(key)
        if hit and hit.mtime == mtime:
            return hit
    idx = MapIndex(key)
    with _lock:
        _cache[key] = idx
    return idx


def _parse_kinds(kinds) -> set:
    if not kinds:
        return set(STRONG)
    if isinstance(kinds, str):
        kinds = kinds.split(",")
    k = {x.strip() for x in kinds if x.strip() in KINDS}
    return k or set(STRONG)


# ── layers ───────────────────────────────────────────────────────────────────

def _in(path, prefix):
    return not prefix or path == prefix or path.startswith(prefix + "/")


def _child(path, prefix):
    """The child of `prefix` that `path` lies in: the next folder after the prefix that is not a
    source-layout folder (layout folders kept in the id), or the file itself when it lies directly
    in the prefix. None if the path is outside."""
    if not _in(path, prefix):
        return None
    acc = prefix.split("/") if prefix else []
    parts = path.split("/")
    for part in parts[len(acc):-1]:
        acc.append(part)
        if part.lower() not in LAYOUT:
            return "/".join(acc)
    return path                                       # a file of this layer


def _collapse(files, prefix):
    """Skip a chain of single folders: the layer opens where it branches."""
    while True:
        kids = {_child(f, prefix) for f in files} - {None}
        if len(kids) == 1:
            k = next(iter(kids))
            if k not in files:                        # a folder, not a file
                prefix = k
                continue
        return prefix


def layer(idx: MapIndex, prefix="", kinds=None, min_links=1, per_node=6, highlight=None):
    """One layer of the map: the folders and files directly under `prefix`, and the links
    between them.

    node  a folder (sized by its files) or a file; `drill` = has sub-folders or files to open;
          cohesion = share of its links (of the selected kinds) that stay inside it
    edge  file links between two nodes: `ab` = links from source to target, `ba` back;
          a file link counts once however many names it carries; each node keeps its
          `per_node` strongest edges with at least `min_links` links
    highlight  files to mark (a trace or deps result): node["hl"] = how many of them it holds"""
    kinds = _parse_kinds(kinds)
    prefix = _collapse(idx.files, norm(prefix).strip("/"))
    files = [f for f in idx.files if _in(f, prefix)]
    node_of = {f: _child(f, prefix) for f in files}
    direct = [f for f in files if node_of[f] == f]
    own_id = (prefix + "/" if prefix else "") + "(own files)"
    if len(direct) > OWN_FILES_MAX:
        for f in direct:
            node_of[f] = own_id
    hl_set = {norm(h) for h in (highlight or [])}
    size, defs, hl = Counter(), Counter(), Counter()
    for f in files:
        size[node_of[f]] += 1
        if f in hl_set:
            hl[node_of[f]] += 1
        defs[node_of[f]] += len(idx.defines.get(f, {}))
    inside, out_n, agg = Counter(), Counter(), {}
    for a in files:
        ua = node_of[a]
        for b, refs in idx.out.get(a, {}).items():
            if not (set().union(*refs.values()) & kinds):
                continue
            ub = node_of.get(b)
            if ub == ua:
                inside[ua] += 1
                continue
            out_n[ua] += 1
            if ub is None:
                continue                              # a link out of this layer
            out_n[ub] += 1
            x, y = sorted((ua, ub))
            e = agg.setdefault((x, y), {"ab": 0, "ba": 0, "names": set()})
            e["ab" if ua == x else "ba"] += 1
            e["names"].update(refs)
    keep, per = set(), defaultdict(list)
    for k, e in agg.items():
        w = e["ab"] + e["ba"]
        if w >= min_links:
            for u in k:
                per[u].append((w, k))
    for lst in per.values():
        keep.update(k for _, k in sorted(lst, reverse=True)[:per_node])
    edges = [{"source": a, "target": b, "weight": e["ab"] + e["ba"], "ab": e["ab"], "ba": e["ba"],
              "names": len(e["names"])} for (a, b), e in agg.items() if (a, b) in keep]
    nodes = []
    for u in sorted(size):
        is_file = u in idx.files and u == node_of.get(u)
        own = u == own_id
        tot = inside[u] + out_n[u]
        label = "(own files)" if own else (u[len(prefix) + 1:] if prefix else u)
        drill = not is_file and not own                 # a folder: its own layer opens on click
        nodes.append({"id": u, "label": label, "file": is_file, "own": own, "files": size[u],
                      "defines": defs[u], "drill": drill,
                      "cohesion": round(inside[u] / tot, 4) if tot else None,
                      "links_in": inside[u], "links_out": out_n[u], "hl": hl[u]})
    crumbs, acc = [], []
    for part in prefix.split("/") if prefix else []:
        acc.append(part)
        crumbs.append("/".join(acc))
    return {"prefix": prefix, "crumbs": crumbs, "nodes": nodes, "edges": edges,
            "kinds": sorted(kinds), "files": len(files), "highlighted": sum(hl.values()),
            "params": {"min_links": min_links, "per_node": per_node}}


def _members(idx, prefix, node):
    """The files a node of a layer stands for."""
    if node.endswith("(own files)"):
        base = node[: -len("(own files)")].rstrip("/")
        return [f for f in idx.files if _in(f, base) and _child(f, base) == f]
    if node in idx.files:
        return [node]
    return [f for f in idx.files if _in(f, node)]


def edge(idx: MapIndex, prefix, a, b, kinds=None, top=12):
    """What one link of the layer is made of: the names each side uses from the other (with
    their kinds and how many files use them), the file pairs that carry it, and kind counts."""
    kinds = _parse_kinds(kinds)
    A, B = set(_members(idx, prefix, a)), set(_members(idx, prefix, b))

    def way(src, dst):
        names = defaultdict(lambda: {"kinds": set(), "files": set(), "in": set()})
        pairs, kc = Counter(), Counter()
        for f in src:
            for g, refs in idx.out.get(f, {}).items():
                if g not in dst:
                    continue
                ks = set().union(*refs.values())
                if not ks & kinds:
                    continue
                sel = {n: nk & kinds for n, nk in refs.items() if nk & kinds}
                pairs[(f, g)] += len(sel)
                for k in ks & kinds:
                    kc[k] += 1
                for n, nk in sel.items():
                    names[n]["kinds"] |= nk
                    names[n]["files"].add(f)
                    names[n]["in"].add(g)
        ranked = sorted(names.items(), key=lambda kv: (-len(kv[1]["files"]), kv[0]))
        return {"links": len(pairs), "kinds": dict(kc),
                "names": [{"name": n, "kinds": sorted(v["kinds"]), "files": len(v["files"]),
                           "defined_in": sorted(v["in"])[:3]} for n, v in ranked[:top * 2]],
                "pairs": [{"from": f, "to": g, "names": c} for (f, g), c in pairs.most_common(top)]}

    return {"a": a, "b": b, "prefix": prefix, "kinds": sorted(kinds), "a_files": len(A), "b_files": len(B),
            "ab": way(A, B), "ba": way(B, A)}


def file_info(idx: MapIndex, path, kinds=None, top=40):
    """One file: what it defines (with line numbers), what it uses and who uses it."""
    path = norm(path)
    if path not in idx.files:
        cand = [f for f in idx.files if f.endswith("/" + path) or f == path]
        if len(cand) != 1:
            raise ValueError(f"file not in the map: {path}")
        path = cand[0]
    kinds = _parse_kinds(kinds)

    def rows(table):
        out = []
        for g, refs in table.items():
            ks = set().union(*refs.values())
            if ks & kinds:
                out.append({"file": g, "kinds": sorted(ks),
                            "names": sorted(n for n, k in refs.items() if k & kinds)[:12],
                            "count": sum(1 for k in refs.values() if k & kinds)})
        out.sort(key=lambda r: (-r["count"], r["file"]))
        return out

    uses, used_by = rows(idx.out.get(path, {})), rows(idx.inc.get(path, {}))
    defs = sorted(idx.defines.get(path, {}).items(), key=lambda kv: kv[1])
    return {"file": path, "defines": [{"name": n, "line": ln} for n, ln in defs],
            "uses": uses[:top], "used_by": used_by[:top], "uses_total": len(uses), "used_by_total": len(used_by),
            "kinds": sorted(kinds)}


# ── trace / deps as trees ─────────────────────────────────────────────────────

def _start(idx, identifier):
    identifier = identifier.strip()
    where = idx.def_where.get(identifier)
    if where:
        f = sorted(where)[0]
        return f, idx.defines[f][identifier], where
    p = norm(identifier)
    matches = [f for f in idx.files if f == p or f.endswith("/" + p) or p in f]
    if matches:
        return sorted(matches, key=len)[0], None, []
    return None, None, []


def walk(idx: MapIndex, identifier, direction="trace", depth=8, kinds=None, limit=400):
    """BFS from the file that defines `identifier` (or a file named so):
    trace — backwards, who refers to it; deps — forwards, what it refers to.
    -> {"start", "line", "also_defined_in", "steps": [{"file", "depth", "from", "names", "kinds"}], "truncated"}"""
    kinds = _parse_kinds(kinds)
    start, line, where = _start(idx, identifier)
    if not start:
        raise ValueError(f"not found in the map: {identifier}")
    table = idx.inc if direction == "trace" else idx.out
    seen = {start}
    queue = [(start, 0)]
    steps = []
    truncated = False
    while queue:
        cur, d = queue.pop(0)
        if d >= depth:
            continue
        for nxt, refs in sorted(table.get(cur, {}).items()):
            ks = set().union(*refs.values())
            if not ks & kinds or nxt in seen:
                continue
            seen.add(nxt)
            if len(steps) >= limit:
                truncated = True
                break
            steps.append({"file": nxt, "depth": d + 1, "from": cur, "kinds": sorted(ks & kinds),
                          "names": sorted(n for n, k in refs.items() if k & kinds)[:6]})
            queue.append((nxt, d + 1))
    return {"start": start, "line": line, "identifier": identifier, "direction": direction,
            "also_defined_in": [f for f in where if f != start][:10], "steps": steps,
            "truncated": truncated, "kinds": sorted(kinds), "depth": depth}


# ── a task text -> files ──────────────────────────────────────────────────────
#
# Keyword extraction first, then the structure: every word of the task becomes the code identifiers it
# names, and the identifiers lead to the files that define them (simrgl exp11).
#   - a word that IS an identifier the code defines (TimestampITCase, RuleUpdate) means exactly it;
#   - any other word means every defined identifier whose subwords contain its subwords of >= 5 letters,
#     as `svitovyd keywords extract -f` reads it ("telemetry" -> TelemetryData, TelemetryDataJsonWriter).
# A word weighs log(files in the map / files defining its identifiers): rare in the code says more. Rare in
# the code is not enough — "because", "their", "between" each sit in one file's identifiers — so a short
# list of common English words is skipped. A word found in more than 2 % of the files says nothing about
# one task and is skipped. The map is all it reads.

_TOKEN = re.compile(r"[A-Za-z_][A-Za-z0-9_]+")
_MIN_PART = 5            # as keywords extract -f
_MAX_SHARE = 0.02

# only words of >= 5 letters can count, so only those are listed: function words and tracker prose
_COMMON = frozenset("""
about above according actually added adding after again against allow allows almost along already also
although always among another anyone anything anyway appear appears around asked available based
because become before behind being below better between beyond cannot cases cause caused causes
certain change changed changes check checked clear close could currently default described different
doesn during each early either else enough ensure every everything example except expected false
fails fine first fixed following found further given going happen happens having however ideally
improve include included including indeed instead issue issues itself known large later least
let's likely little longer looks makes maybe means might minor missing moment more mostly much
multiple needed needs never newer noticed number often other others otherwise outside perhaps
please possible possibly previous previously probably problem proper properly provide provided
quite rather really reason related relevant removed replace require required right same seems
several should shown shows similar simple simply since small something sometimes still such
support supported sure their there these thing things think third those though three through
today together trying under unless until update updated using usually value various version
wants where whether which while whole within without works would wouldn wrong years""".split())


def _subwords(name: str) -> frozenset:
    from .query import _split_identifier
    return frozenset(_split_identifier(name))


def _word_index(idx: MapIndex):
    """identifier -> its subwords, subword -> identifiers (built once per map)"""
    wi = getattr(idx, "_word_index", None)
    if wi is None:
        parts = {name: _subwords(name) for name in idx.def_where}
        by_part = defaultdict(list)
        for name, ps in parts.items():
            for p in ps:
                by_part[p].append(name)
        wi = idx._word_index = (parts, by_part)
    return wi


def files_for_text(idx: MapIndex, text: str, top=50):
    """The files that define the identifiers a task text names, best first (the rules above).
    -> {"files": [{"file", "score", "names"}],             names: the identifiers it defines that matched
        "identifiers": [{"name", "defined_in"}],           words that are identifiers the code defines
        "words": [{"word", "identifiers", "files", "weight"}]}   every word that counted"""
    n = max(1, len(idx.files))
    parts, by_part = _word_index(idx)
    seen, score, names = set(), defaultdict(float), defaultdict(list)
    idents, words = [], []
    for m in _TOKEN.finditer(text or ""):
        w = m.group()
        exact = idx.def_where.get(w)
        if exact:
            key = ("=", w)
            matched = [w]
        else:
            q = frozenset(p for p in _subwords(w) if len(p) >= _MIN_PART)
            if not q:
                continue
            key = q
            first = min(q, key=lambda p: len(by_part.get(p, ())))
            matched = [x for x in by_part.get(first, ()) if q <= parts[x]]
        if key in seen:
            continue
        seen.add(key)
        if not matched:
            continue
        files = {f for x in matched for f in idx.def_where[x]}
        if len(files) > max(_MAX_SHARE * n, 3):        # 2 % of a big map; a small map keeps rarer words
            continue
        if w.lower() in _COMMON:
            continue
        weight = math.log(n / len(files))
        if weight <= 0:
            continue
        if exact:
            idents.append({"name": w, "defined_in": len(exact)})
        words.append({"word": w, "identifiers": len(matched), "files": len(files), "weight": round(weight, 3)})
        for f in files:
            score[f] += weight
        for x in matched:                       # which of its identifiers each file defines (a few)
            for f in idx.def_where[x]:
                if len(names[f]) < 6 and x not in names[f]:
                    names[f].append(x)
    ranked = sorted(score, key=lambda f: (-score[f], f))[:top]
    return {"files": [{"file": f, "score": round(score[f], 3), "names": names[f]} for f in ranked],
            "identifiers": idents, "words": sorted(words, key=lambda x: -x["weight"])}


# ── find, keywords, sym ───────────────────────────────────────────────────────

def find(idx: MapIndex, query, limit=200):
    """find_map's filter syntax, as blocks: [{"file", "defines": [...], "links": [{"file", "refs"}]}]."""
    from .query import find_map
    hits, _ = find_map(idx.path, query)
    out = []
    for block in hits[:limit]:
        lines = block.split("\n")
        rec = {"file": norm(lines[0]), "defines": [], "links": [], "other": []}
        for ln in lines[1:]:
            s = ln.strip()
            if s.startswith("defines :"):
                rec["defines"] = [x.strip() for x in s.split(":", 1)[1].split(", ") if x.strip()]
            elif s.startswith("links"):
                body = s.split("→", 1)[-1].strip()
                if " (" in body:
                    f, refs = body.split(" (", 1)
                    rec["links"].append({"file": norm(f), "refs": refs.rstrip(")")})
                else:
                    rec["links"].append({"file": norm(body), "refs": ""})
            elif s:
                rec["other"].append(s)
        out.append(rec)
    return {"query": query, "hits": out, "total": len(hits), "truncated": len(hits) > limit}


def keywords(idx: MapIndex, k=50, kinds=None):
    """Defined identifiers ranked by how many files refer to them."""
    kinds = _parse_kinds(kinds)
    users = defaultdict(set)
    for a, row in idx.out.items():
        for b, refs in row.items():
            for n, nk in refs.items():
                if nk & kinds:
                    users[n].add(a)
    ranked = sorted(idx.def_where, key=lambda n: (-len(users.get(n, ())), n))[:k]
    return {"total_defined": len(idx.def_where), "kinds": sorted(kinds),
            "items": [{"name": n, "files": len(users.get(n, ())), "defined_in": sorted(idx.def_where[n])[:3]}
                      for n in ranked]}


def sym(idx: MapIndex, k=10, kinds=None, orphans_top=60):
    """Asymmetry and cohesion (query.sym_report's measures) as data: orphan identifiers (defined,
    never referred to), the most referred-to names and how much of their use stays in one folder."""
    kinds = _parse_kinds(kinds)
    called, calls = set(), defaultdict(list)
    for a, row in idx.out.items():
        for b, refs in row.items():
            for n, nk in refs.items():
                if nk & kinds:
                    called.add(n)
                    calls[n].append((a, b))
    orphans = sorted((n, sorted(w)[0]) for n, w in idx.def_where.items() if n not in called)
    hot = sorted(calls, key=lambda n: -len({c for c, _ in calls[n]}))[:k]
    rows = []
    for n in hot:
        cs = calls[n]
        intra = sum(1 for c, t in cs if os.path.dirname(c) == os.path.dirname(t))
        rows.append({"name": n, "callers": len({c for c, _ in cs}), "intra": round(intra / len(cs), 3)})
    total = len(idx.def_where)
    return {"defined": total, "orphans": len(orphans),
            "asymmetry": round(len(orphans) / total, 4) if total else 0.0,
            "cohesion": round(sum(r["intra"] for r in rows) / len(rows), 3) if rows else 0.0,
            "hotspots": rows, "orphan_list": [{"name": n, "file": f} for n, f in orphans[:orphans_top]],
            "kinds": sorted(kinds), "k": k}


def idiff(prev: MapIndex, curr: MapIndex):
    """Structural drift between two snapshots: new/healed orphans, deleted files still referred to."""
    def orphans(idx):
        called = {n for row in idx.out.values() for refs in row.values() for n in refs}
        return {n: sorted(w)[0] for n, w in idx.def_where.items() if n not in called}
    op, oc = orphans(prev), orphans(curr)
    deleted = {b for row in prev.out.values() for b in row} - set(curr.defines)
    ghosts = []
    for f in sorted(deleted):
        names = sorted({n for row in prev.out.values() if f in row for n in row[f]})
        if names:
            ghosts.append({"file": f, "names": names[:20]})
    delta = len(oc) - len(op)
    return {"before": len(op), "after": len(oc), "drift": delta,
            "label": "degradation" if delta > 0 else ("healing" if delta < 0 else "neutral"),
            "new_orphans": [{"name": n, "file": f} for n, f in sorted(oc.items()) if n not in op][:200],
            "healed": [{"name": n, "file": f} for n, f in sorted(op.items()) if n not in oc][:200],
            "ghosts": ghosts[:100], "prev": prev.path, "curr": curr.path}
