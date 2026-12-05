"""Python reference implementation of EAR and MAR (docs/SCORING_AND_ALERTS.md §2).

The TypeScript app must match these numbers to 1e-3 on the shared fixtures
(`app/src/pipeline/face/__fixtures__/landmarks.json`). Regenerate the fixtures with:

    python ml/reference/features.py --write-fixtures
"""

from __future__ import annotations

import argparse
import json
import math
import random
from pathlib import Path

RIGHT_EYE = (33, 160, 158, 133, 153, 144)
LEFT_EYE = (362, 385, 387, 263, 373, 380)
MOUTH_VERTICAL = ((82, 87), (13, 14), (312, 317))
MOUTH_CORNERS = (78, 308)
N_LANDMARKS = 478

Point = tuple[float, float]


def _dist(a: Point, b: Point, aspect: float) -> float:
    return math.hypot((a[0] - b[0]) * aspect, a[1] - b[1])


def eye_aspect_ratio(lm: list[Point], idx: tuple[int, ...], aspect: float = 1.0) -> float:
    p1, p2, p3, p4, p5, p6 = (lm[i] for i in idx)
    horiz = _dist(p1, p4, aspect)
    if horiz < 1e-9:
        return 0.0
    return (_dist(p2, p6, aspect) + _dist(p3, p5, aspect)) / (2 * horiz)


def ear(lm: list[Point], aspect: float = 1.0) -> float:
    return (eye_aspect_ratio(lm, LEFT_EYE, aspect) + eye_aspect_ratio(lm, RIGHT_EYE, aspect)) / 2


def mar(lm: list[Point], aspect: float = 1.0) -> float:
    width = _dist(lm[MOUTH_CORNERS[0]], lm[MOUTH_CORNERS[1]], aspect)
    if width < 1e-9:
        return 0.0
    v = [_dist(lm[a], lm[b], aspect) for a, b in MOUTH_VERTICAL]
    return sum(v) / 3 / width


def _synthetic_face(rng: random.Random, eye_open: float, mouth_open: float) -> list[Point]:
    """Random landmarks with plausible eye and mouth geometry (only the indices we use matter)."""
    lm = [(rng.random(), rng.random()) for _ in range(N_LANDMARKS)]

    def place_eye(idx: tuple[int, ...], cx: float, cy: float) -> None:
        w = 0.06 + rng.uniform(-0.005, 0.005)
        h = w * eye_open
        p1, p2, p3, p4, p5, p6 = idx
        lm[p1] = (cx - w / 2, cy)
        lm[p4] = (cx + w / 2, cy)
        lm[p2] = (cx - w / 6, cy - h / 2 + rng.uniform(-0.002, 0.002))
        lm[p3] = (cx + w / 6, cy - h / 2 + rng.uniform(-0.002, 0.002))
        lm[p6] = (cx - w / 6, cy + h / 2 + rng.uniform(-0.002, 0.002))
        lm[p5] = (cx + w / 6, cy + h / 2 + rng.uniform(-0.002, 0.002))

    place_eye(RIGHT_EYE, 0.40, 0.40)
    place_eye(LEFT_EYE, 0.60, 0.40)
    mw = 0.14
    lm[78] = (0.43, 0.65)
    lm[308] = (0.57, 0.65)
    for k, (a, b) in enumerate(MOUTH_VERTICAL):
        x = 0.46 + 0.04 * k
        lm[a] = (x, 0.65 - mw * mouth_open / 2)
        lm[b] = (x, 0.65 + mw * mouth_open / 2 + rng.uniform(-0.002, 0.002))
    return lm


def write_fixtures(path: Path) -> None:
    rng = random.Random(42)
    cases = []
    for eye_open, mouth_open, aspect in [
        (0.30, 0.05, 1.0),
        (0.10, 0.05, 1.0),
        (0.30, 0.80, 1.0),
        (0.25, 0.40, 4 / 3),
        (0.05, 0.02, 16 / 9),
    ]:
        lm = _synthetic_face(rng, eye_open, mouth_open)
        cases.append(
            {
                "aspect": aspect,
                "landmarks": [[round(x, 6), round(y, 6)] for x, y in lm],
                "ear": ear(lm, aspect),
                "mar": mar(lm, aspect),
            }
        )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"generator": "ml/reference/features.py", "cases": cases}))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--write-fixtures", action="store_true")
    args = ap.parse_args()
    root = Path(__file__).resolve().parents[2]
    if args.write_fixtures:
        out = root / "app/src/pipeline/face/__fixtures__/landmarks.json"
        write_fixtures(out)
        print(f"wrote {out}")
