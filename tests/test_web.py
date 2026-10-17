"""Tests for svitovyd.graph (the map as data) and svitovyd.server (the web UI's API)."""
import os

import pytest

from svitovyd import graph as G

MAP = """# svitovyd map — C:\\proj  depth:2

svc/core/src/main/java/org/x/Service.java
  defines : Service(ln:3), run(ln:9)
  links  → svc/core/src/main/java/org/x/Repo.java (call:find, import:Repo)

svc/core/src/main/java/org/x/Repo.java
  defines : Repo(ln:2), find(ln:5)

svc/web/Page.js
  defines : Page(ln:1)
  links  → svc/core/src/main/java/org/x/Service.java (import:Service)
  links  → svc/core/src/main/java/org/x/Repo.java (expr:find)

svc/web/Style.css
  defines : page(ln:1)

README.md
  defines : intro(ln:1)
  links  → svc/web/Page.js (expr:Page)
"""


@pytest.fixture
def map_path(tmp_path):
    d = tmp_path / ".svitovyd"
    d.mkdir()
    p = d / "map.txt"
    p.write_text(MAP, encoding="utf-8")
    return str(p)


def test_layers_open_one_folder_at_a_time(map_path):
    idx = G.load(map_path)
    assert idx.root == "C:\\proj" and len(idx.files) == 5
    top = G.layer(idx, "")
    ids = {n["id"] for n in top["nodes"]}
    assert ids == {"svc", "README.md"}                       # README is a file node of the root layer
    assert next(n for n in top["nodes"] if n["id"] == "README.md")["file"]
    assert top["edges"] == []                                # README -> app is expr only: left out by default
    with_expr = G.layer(idx, "", kinds="import,call,ref,expr")
    assert len(with_expr["edges"]) == 1
    app = G.layer(idx, "svc")
    (e,) = app["edges"]
    assert {e["source"], e["target"]} == {"svc/core", "svc/web"} and e["weight"] == 1
    # core opens where it branches: src/main/java/org/x is a chain of single folders
    core = G.layer(idx, "svc/core")
    assert core["prefix"] == "svc/core/src/main/java/org/x"
    assert {n["id"] for n in core["nodes"] if n["file"]} == {
        "svc/core/src/main/java/org/x/Service.java", "svc/core/src/main/java/org/x/Repo.java"}


def test_edge_file_and_walk(map_path):
    idx = G.load(map_path)
    d = G.edge(idx, "svc", "svc/core", "svc/web")
    assert d["ba"]["links"] == 1 and d["ba"]["names"][0]["name"] == "Service"
    assert d["ab"]["links"] == 0
    f = G.file_info(idx, "Repo.java")                        # a unique file name is enough
    assert [x["name"] for x in f["defines"]] == ["Repo", "find"]
    assert [r["file"] for r in f["used_by"]] == ["svc/core/src/main/java/org/x/Service.java"]   # Page.js is expr only
    t = G.walk(idx, "find", "trace", depth=4)
    assert t["start"].endswith("Repo.java") and [s["file"].split("/")[-1] for s in t["steps"]] == ["Service.java", "Page.js"]
    d2 = G.walk(idx, "svc/web/Page.js", "deps", depth=1)
    assert [s["file"].split("/")[-1] for s in d2["steps"]] == ["Service.java"]
    hl = G.layer(idx, "svc", highlight=[s["file"] for s in t["steps"]])
    assert {n["id"]: n["hl"] for n in hl["nodes"]} == {"svc/core": 1, "svc/web": 1}


def test_find_keywords_sym_idiff(map_path, tmp_path):
    idx = G.load(map_path)
    assert [h["file"] for h in G.find(idx, "Page")["hits"]] == ["svc/web/Page.js"]
    top = G.keywords(idx, 3)["items"]
    assert top[0]["name"] in ("Repo", "Service", "find") and top[0]["files"] == 1
    s = G.sym(idx, 3)
    assert s["defined"] == 7 and s["orphans"] == 4          # run, Page, page, intro: nothing refers to them (strong kinds)
    prev = tmp_path / "prev.txt"
    prev.write_text(MAP.replace("  defines : page(ln:1)\n", "  defines : page(ln:1), old(ln:2)\n"), encoding="utf-8")
    drift = G.idiff(G.load(str(prev)), idx)
    assert drift["drift"] == -1 and drift["label"] == "healing"


def test_server_reads_maps_only(map_path, tmp_path, monkeypatch):
    from svitovyd import server
    monkeypatch.setattr(server, "HOME", tmp_path / "home")
    monkeypatch.setattr(server, "REGISTRY", tmp_path / "home" / "maps.json")
    monkeypatch.setattr(server, "_start", str(tmp_path))
    c = server.create_app().test_client()
    maps = c.get("/api/maps").get_json()["maps"]
    assert [m["map"] for m in maps] == [os.path.abspath(map_path)]       # discovered under the start folder
    r = c.post("/api/layer", json={"map": map_path, "prefix": "svc"}).get_json()
    assert len(r["edges"]) == 1
    secret = tmp_path / "secret.txt"
    secret.write_text("password", encoding="utf-8")
    bad = c.get(f"/api/download?map={secret}")
    assert bad.status_code == 400                                          # never sends a file that is not a map
    assert c.post("/api/walk", json={"map": map_path, "identifier": "nope"}).status_code == 400
    ok = c.post("/api/maps/open", json={"map": str(tmp_path)}).get_json()  # a project folder opens its map
    assert ok["map"] == os.path.abspath(map_path)


def test_server_task_search(map_path, tmp_path, monkeypatch):
    from svitovyd import server
    monkeypatch.setattr(server, "HOME", tmp_path / "home")
    monkeypatch.setattr(server, "REGISTRY", tmp_path / "home" / "maps.json")
    c = server.create_app().test_client()
    r = c.post("/api/search", json={"map": map_path, "text": "The Service fails to find the Repo"}).get_json()
    assert {x["file"] for x in r["files"]} >= {"svc/core/src/main/java/org/x/Service.java",
                                               "svc/core/src/main/java/org/x/Repo.java"}
    assert {i["name"] for i in r["identifiers"]} >= {"Service", "Repo"}
    assert c.post("/api/search", json={"map": map_path, "text": ""}).status_code == 400
