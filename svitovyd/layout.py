"""Where svitovyd keeps a map: <folder>/.svitovyd/<name>/map.txt (keyword.txt, map_d3.txt beside it).

The rule of every pantheon tool (simrgl AGENTS.md, 2026-11-04): the tool's dot-folder, one folder per project
inside it — never files straight in .svitovyd/. <name> defaults to the folder's own name.

Readers find "the map of a folder" with find_map(): the one named like the folder, else the only one, else the
first by name. A map written before the rule (.svitovyd/map.txt) is still read — never written.
Other tools (magura, simargl, boyan, 1bcoder) keep a copy of find_map's few lines and need not import svitovyd.
"""
from __future__ import annotations

import os
import re

STORE = ".svitovyd"
MAP = "map.txt"


def default_name(folder: str) -> str:
    n = re.sub(r"[^A-Za-z0-9._-]", "_", os.path.basename(os.path.abspath(folder))).strip("._-")
    return n or "project"


def check_name(name: str) -> str:
    name = (name or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", name) or name.endswith("."):
        raise ValueError(f"a map name: letters, digits, . _ - (got {name!r})")
    return name


def map_path(folder: str, name: str | None = None) -> str:
    """Where a new map of `folder` goes."""
    return os.path.join(os.path.abspath(folder), STORE, check_name(name or default_name(folder)), MAP)


def maps_in(folder: str) -> list[str]:
    """Every map of a folder: .svitovyd/<name>/map.txt by name, then a map written before the rule."""
    d = os.path.join(os.path.abspath(folder), STORE)
    out = []
    if os.path.isdir(d):
        out = [os.path.join(d, n, MAP) for n in sorted(os.listdir(d)) if os.path.isfile(os.path.join(d, n, MAP))]
        if os.path.isfile(os.path.join(d, MAP)):
            out.append(os.path.join(d, MAP))
    return out


def find_map(folder: str = ".", name: str | None = None) -> str | None:
    """The map of a folder: the named one, else the one named like the folder, else the only / first."""
    found = maps_in(folder)
    if name:
        p = os.path.join(os.path.abspath(folder), STORE, name, MAP)
        return p if os.path.isfile(p) else None
    own = os.path.join(os.path.abspath(folder), STORE, default_name(folder), MAP)
    if own in found:
        return own
    return found[0] if found else None


def default_map(folder: str = ".") -> str:
    """The map a command reads when none is given: the folder's map, else where `svitovyd index` would write it."""
    return find_map(folder) or map_path(folder)


def project_folder(map_file: str) -> str:
    """The folder a map describes: <folder>/.svitovyd/<name>/map.txt (or <folder>/.svitovyd/map.txt) -> <folder>."""
    d = os.path.dirname(os.path.abspath(map_file))
    if os.path.basename(d) == STORE:
        return os.path.dirname(d)
    if os.path.basename(os.path.dirname(d)) == STORE:
        return os.path.dirname(os.path.dirname(d))
    return d
