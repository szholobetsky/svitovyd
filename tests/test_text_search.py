"""svitovyd.graph.files_for_text: a task text -> the files that define what it names (keywords first)."""
from svitovyd import graph as G

FILES = {
    "tel/TelemetryData.java": ["TelemetryData", "getCloudUsage"],
    "tel/TelemetryDataJsonWriter.java": ["TelemetryDataJsonWriter", "writeCloudUsage"],
    "it/TimestampITCase.java": ["TimestampITCase"],
    "misc/Because.java": ["becauseOfThat"],
}
FILES.update({f"other/F{i}.java": [f"Other{i}", "timestampOf"] for i in range(20)})


def _map(tmp_path):
    blocks = [f"{f}\n  defines : " + ", ".join(f"{d}(ln:{i + 1})" for i, d in enumerate(ds)) for f, ds in FILES.items()]
    p = tmp_path / "map.txt"
    p.write_text("# svitovyd map — C:\proj  depth:2\n\n" + "\n\n".join(blocks) + "\n", encoding="utf-8")
    return G.load(str(p))


def test_a_word_becomes_the_identifiers_it_names(tmp_path):
    idx = _map(tmp_path)
    r = G.files_for_text(idx, "Openshift telemetry does not report cloud usage")
    top = [x["file"] for x in r["files"][:2]]
    assert set(top) == {"tel/TelemetryData.java", "tel/TelemetryDataJsonWriter.java"}
    assert any(w["word"] == "telemetry" for w in r["words"])


def test_an_identifier_counts_as_itself_not_as_its_subwords(tmp_path):
    # TimestampITCase is defined: it means that file, not every file with "timestamp" in a name
    idx = _map(tmp_path)
    r = G.files_for_text(idx, "TimestampITCase generates test artifacts outside of tmp folder")
    assert r["files"][0]["file"] == "it/TimestampITCase.java"
    assert [i["name"] for i in r["identifiers"]] == ["TimestampITCase"]


def test_common_english_is_skipped(tmp_path):
    # "because" sits in one file's identifiers — rare in the code, yet it names nothing
    idx = _map(tmp_path)
    assert not any(x["file"] == "misc/Because.java" for x in G.files_for_text(idx, "it fails because of that")["files"])
