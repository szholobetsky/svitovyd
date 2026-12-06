"""A map lives in <folder>/.svitovyd/<name>/map.txt (the pantheon's .<tool>/<name>/ rule)."""
import os
import subprocess
import sys

from svitovyd import layout


def test_index_writes_the_named_map_and_readers_find_it(tmp_path):
    proj = tmp_path / "my proj"
    proj.mkdir()
    (proj / "a.py").write_text("def alpha():\n    return 1\n", encoding="utf-8")
    run = lambda *a: subprocess.run([sys.executable, "-m", "svitovyd.cli", *a], cwd=proj, capture_output=True,
                                    text=True, encoding="utf-8")
    r = run("index", ".")
    assert r.returncode == 0, r.stderr
    mp = proj / ".svitovyd" / "my_proj" / "map.txt"
    assert mp.is_file() and not (proj / ".svitovyd" / "map.txt").exists()
    assert layout.find_map(proj) == str(mp) and layout.project_folder(str(mp)) == str(proj)
    assert "alpha" in run("find", "a.py").stdout                    # the default map is the folder's own
    assert run("index", ".", "--name", "second").returncode == 0
    assert [os.path.basename(os.path.dirname(p)) for p in layout.maps_in(proj)] == ["my_proj", "second"]
    assert layout.find_map(proj) == str(mp)                          # the one named like the folder first


def test_a_map_written_before_the_rule_is_still_read(tmp_path):
    d = tmp_path / ".svitovyd"
    d.mkdir()
    (d / "map.txt").write_text("# svitovyd map\n", encoding="utf-8")
    assert layout.find_map(tmp_path) == str(d / "map.txt")
    assert layout.project_folder(str(d / "map.txt")) == str(tmp_path)
