"""Builds synthetic sensors.jsonl logs for replay scenarios (docs/DEMO_AND_EVALUATION.md §2).

Pair them with a parked face video via meta.json to test the fusion story safely, e.g. a long
blink video + `swerve` log = S7 (drowsy + swerving). Logs are marked synthetic in meta.json.

    python scripts/make_sensor_log.py cruise   --speed 50 --seconds 60 > replays/samples/cruise_50.jsonl
    python scripts/make_sensor_log.py swerve   --at 20 > replays/samples/swerve_at_20s.jsonl
    python scripts/make_sensor_log.py brake    --at 20 > replays/samples/harsh_brake_at_20s.jsonl
    python scripts/make_sensor_log.py speeding --speed 75 > replays/samples/speeding_75.jsonl
"""

from __future__ import annotations

import argparse
import json
import math
import random
import sys

G = 9.80665
LAT0, LON0 = 12.9716, 77.5946  # Bengaluru


def generate(kind: str, seconds: float, speed: float, at: float, seed: int = 1) -> list[dict]:
    rnd = random.Random(seed)
    out: list[dict] = []
    lat, lon = LAT0, LON0
    heading = 90.0
    # Phone upright in portrait, screen facing the driver: gravity on +Y, forward is −Z.
    for i in range(int(seconds * 60)):
        t = i * 1000 / 60
        s = t / 1000
        fwd = lat_g = 0.0
        if kind == "brake" and at <= s < at + 1.2:
            fwd = -0.55
        if kind == "swerve" and at <= s < at + 0.7:
            lat_g = 0.5
        if kind == "swerve" and at + 0.9 <= s < at + 1.6:
            lat_g = -0.5
        noise = lambda: rnd.gauss(0, 0.02)  # noqa: E731
        acc = [lat_g * G + noise(), noise(), -fwd * G + noise()]
        out.append(
            {
                "kind": "motion",
                "t": round(t, 1),
                "acc": [round(a, 3) for a in acc],
                "accG": [round(acc[0], 3), round(G + acc[1], 3), round(acc[2], 3)],
                "gyro": [0, 0, round(lat_g * 30, 2)],
            }
        )
        if i % 60 == 0:
            v = speed
            if kind == "brake" and s >= at:
                v = max(0.0, speed - 20)
            lon += (v / 3.6) / (111_320 * math.cos(math.radians(lat)))
            out.append(
                {"kind": "geo", "t": round(t, 1), "lat": round(lat, 6), "lon": round(lon, 6),
                 "speedKmh": v, "accuracyM": 5, "heading": heading}
            )  # fmt: skip
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("kind", choices=["cruise", "brake", "swerve", "speeding"])
    ap.add_argument("--seconds", type=float, default=60)
    ap.add_argument("--speed", type=float, default=50)
    ap.add_argument("--at", type=float, default=20, help="event time in seconds")
    a = ap.parse_args()
    for row in generate(a.kind, a.seconds, a.speed, a.at):
        sys.stdout.write(json.dumps(row) + "\n")


if __name__ == "__main__":
    main()
