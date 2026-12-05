import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "reference"))

from features import LEFT_EYE, RIGHT_EYE, ear, mar  # noqa: E402


def _face(eye_h: float, mouth_h: float):
    lm = [(0.0, 0.0)] * 478
    lm = list(lm)
    for idx, cx in ((RIGHT_EYE, 0.4), (LEFT_EYE, 0.6)):
        p1, p2, p3, p4, p5, p6 = idx
        lm[p1], lm[p4] = (cx - 0.03, 0.4), (cx + 0.03, 0.4)
        lm[p2], lm[p3] = (cx - 0.01, 0.4 - eye_h / 2), (cx + 0.01, 0.4 - eye_h / 2)
        lm[p6], lm[p5] = (cx - 0.01, 0.4 + eye_h / 2), (cx + 0.01, 0.4 + eye_h / 2)
    lm[78], lm[308] = (0.43, 0.65), (0.57, 0.65)
    for a, b in ((82, 87), (13, 14), (312, 317)):
        lm[a], lm[b] = (0.5, 0.65 - mouth_h / 2), (0.5, 0.65 + mouth_h / 2)
    return lm


def test_ear_is_height_over_width():
    assert abs(ear(_face(0.018, 0.0)) - 0.3) < 1e-9
    assert ear(_face(0.0, 0.0)) == 0.0


def test_mar_is_opening_over_width():
    assert abs(mar(_face(0.02, 0.07)) - 0.5) < 1e-9
