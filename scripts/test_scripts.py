"""Tests for the evaluation scripts (run: pytest scripts)."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import evaluate_replay as ev  # noqa: E402
import make_sensor_log as msl  # noqa: E402


def _session(tmp: Path, name: str, scenario: str, labels, events, entries, minutes=10):
    d = tmp / name
    d.mkdir()
    (d / "meta.json").write_text(json.dumps({"scenario": scenario, "labels": labels}))
    report = {"startT": 0, "endT": minutes * 60_000, "events": events, "trace": [], "l2Entries": entries}
    (d / "report.json").write_text(json.dumps(report))
    return d


def test_e2_and_e3(tmp_path):
    s3 = _session(
        tmp_path, "s3", "S3",
        [{"type": "microsleep", "start": 10_000, "end": 12_500}],
        [{"type": "microsleep", "t": 10_050, "durationMs": 2450, "alertLevel": 2},
         {"type": "yawn", "t": 50_000, "durationMs": 2000, "alertLevel": 0}],
        {"camera_only": [12_000], "motion_only": [], "fusion": [12_050]},
    )  # fmt: skip
    s1 = _session(
        tmp_path, "s1", "S1", [], [], {"camera_only": [5_000, 90_000], "motion_only": [], "fusion": []}
    )
    sessions = [ev.load(s3), ev.load(s1)]
    e2 = ev.score_events(sessions)
    assert e2["microsleep"] == {"tp": 1, "fn": 0, "fp": 0, "delays": [50]}
    assert e2["yawn"]["fp"] == 1
    e3 = ev.score_fusion(sessions)
    assert e3["fusion"]["caught"] == 1 and e3["fusion"]["false"] == 0
    assert e3["camera_only"]["false"] == 2
    md = ev.render(e2, e3, 2)
    assert "| microsleep | 1 | 1.00 | 1.00 | 0.1 |" in md


def test_swerve_log_has_both_directions():
    rows = msl.generate("swerve", seconds=30, speed=50, at=10)
    lat = [r["acc"][0] for r in rows if r["kind"] == "motion"]
    assert max(lat) > 0.4 * msl.G and min(lat) < -0.4 * msl.G
    assert all(r["speedKmh"] == 50 for r in rows if r["kind"] == "geo")
