"""Motion pre-processing shared by training and the phone (docs/MODELS_AND_TRAINING.md §3).

This module is the **reference** for the TypeScript port in `app/src/pipeline/motion/`. Anything
that changes here must change there too; `fixtures/preprocess_golden.json` pins the numbers
(regenerate with `python -m driving_events.preprocess --write-fixtures`).

Model input contract (one window, shape ``(100, 6)``, float32, 50 Hz, 2 s):

====  ==========  =====  ============================================================
 ch    name        unit   meaning
====  ==========  =====  ============================================================
 0     a_fwd       g      linear acceleration along the car's forward axis (+ = speeding up)
 1     a_lat       g      linear acceleration along ``up × forward`` (+ = towards the left)
 2     a_up        g      linear acceleration along up (gravity removed)
 3     w_fwd       deg/s  angular rate about forward (roll)
 4     w_lat       deg/s  angular rate about lateral (pitch)
 5     w_up        deg/s  angular rate about up (yaw, + = turning left)
====  ==========  =====  ============================================================

Every channel is passed through the same one-pole low-pass filter (5 Hz) the app's rules use
(`LowPass` in `app/src/pipeline/motion/axis.ts`), sample by sample, *after* rotation into the
vehicle frame. Browser `DeviceMotionEvent.rotationRate` is ``(alpha, beta, gamma)`` = rates about
the phone's ``(z, x, y)`` axes in deg/s: reorder to ``(x, y, z)`` before rotating.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

G_MS2 = 9.80665
FS_HZ = 50
WINDOW = 100  # 2 s
HOP = 50  # 50 % overlap
LOWPASS_HZ = 5.0
CLASSES = ("normal", "harsh_brake", "rapid_accel", "sharp_turn", "swerve")
CHANNELS = ("a_fwd", "a_lat", "a_up", "w_fwd", "w_lat", "w_up")

FIXTURE_PATH = Path(__file__).resolve().parent / "fixtures" / "preprocess_golden.json"


def resample(
    t_s: np.ndarray, x: np.ndarray, fs: float = FS_HZ, grid: np.ndarray | None = None
) -> tuple[np.ndarray, np.ndarray]:
    """Linear interpolation of irregular samples ``x`` (N, C) at times ``t_s`` onto a ``fs`` grid
    (or onto ``grid`` if given)."""
    t_s = np.asarray(t_s, dtype=np.float64)
    x = np.asarray(x, dtype=np.float64)
    order = np.argsort(t_s, kind="stable")
    t_s, x = t_s[order], x[order]
    keep = np.concatenate([[True], np.diff(t_s) > 0])  # drop duplicate timestamps
    t_s, x = t_s[keep], x[keep]
    if grid is None:
        grid = np.arange(t_s[0], t_s[-1] + 1e-9, 1.0 / fs)
    out = np.stack([np.interp(grid, t_s, x[:, c]) for c in range(x.shape[1])], axis=1)
    return grid, out


def lowpass(t_ms: np.ndarray, x: np.ndarray, cutoff_hz: float = LOWPASS_HZ) -> np.ndarray:
    """One-pole IIR low-pass, identical to the app's ``LowPass.step`` (first sample passes through).

    ``t_ms`` in milliseconds like the app; ``x`` is (N,) or (N, C).
    """
    x = np.asarray(x, dtype=np.float64)
    squeeze = x.ndim == 1
    if squeeze:
        x = x[:, None]
    y = np.empty_like(x)
    rc = 1.0 / (2 * np.pi * cutoff_hz)
    y[0] = x[0]
    for i in range(1, len(x)):
        dt = max(0.0, (t_ms[i] - t_ms[i - 1]) / 1000.0)
        alpha = dt / (rc + dt)
        y[i] = y[i - 1] + alpha * (x[i] - y[i - 1])
    return y[:, 0] if squeeze else y


def vehicle_basis(up: np.ndarray, forward_hint: np.ndarray) -> np.ndarray:
    """Rows = unit (forward, lateral, up) vectors, matching ``createAxisState`` in axis.ts."""
    up = np.asarray(up, dtype=np.float64)
    up = up / np.linalg.norm(up)
    f = np.asarray(forward_hint, dtype=np.float64)
    f = f - up * np.dot(f, up)
    if np.linalg.norm(f) < 0.5 * np.linalg.norm(forward_hint):
        f = np.array([0.0, 1.0, 0.0]) - up * up[1]
    f = f / np.linalg.norm(f)
    lat = np.cross(up, f)
    lat = lat / np.linalg.norm(lat)
    return np.stack([f, lat, up])


def phone_to_model_input(
    t_ms: np.ndarray, lin_acc_ms2: np.ndarray, gyro_deg_s: np.ndarray, basis: np.ndarray
) -> np.ndarray:
    """Phone-frame samples (already at 50 Hz) → filtered ``(N, 6)`` vehicle-frame channels."""
    acc = (np.asarray(lin_acc_ms2) @ basis.T) / G_MS2
    gyr = np.asarray(gyro_deg_s) @ basis.T
    return lowpass(t_ms, np.concatenate([acc, gyr], axis=1)).astype(np.float32)


def windows(x: np.ndarray, size: int = WINDOW, hop: int = HOP) -> tuple[np.ndarray, np.ndarray]:
    """Slices ``(N, C)`` into ``(K, size, C)`` windows; also returns each window's start index."""
    if len(x) < size:
        return np.empty((0, size, x.shape[1]), np.float32), np.empty((0,), int)
    starts = np.arange(0, len(x) - size + 1, hop)
    return np.stack([x[s : s + size] for s in starts]).astype(np.float32), starts


def rules_baseline(win: np.ndarray, hold: int = 15) -> int:
    """Window-level approximation of the app's motion rules (thresholds.ts) for comparison.

    ``hold`` samples = 300 ms at 50 Hz. Returns a class index into ``CLASSES``.
    """

    def held(mask: np.ndarray) -> bool:
        run = best = 0
        for m in mask:
            run = run + 1 if m else 0
            best = max(best, run)
        return best >= hold

    fwd, lat = win[:, 0], win[:, 1]
    left, right = held(lat >= 0.4), held(lat <= -0.4)
    if left and right:
        return CLASSES.index("swerve")
    if held(fwd <= -0.4):
        return CLASSES.index("harsh_brake")
    if left or right:
        return CLASSES.index("sharp_turn")
    if held(fwd >= 0.3):
        return CLASSES.index("rapid_accel")
    return CLASSES.index("normal")


def _golden() -> dict:
    rng = np.random.default_rng(7)
    n = 160
    t_ms = np.arange(n) * 20.0
    up = np.array([0.1, 9.6, 1.8])
    fwd_hint = np.array([0.0, 0.2, -1.0])
    basis = vehicle_basis(up, fwd_hint)
    lin = rng.normal(0, 1.5, (n, 3))
    lin[40:80] += basis[0] * -5.0  # a braking pulse along forward
    gyro = rng.normal(0, 3.0, (n, 3))
    out = phone_to_model_input(t_ms, lin, gyro, basis)
    win, starts = windows(out)
    return {
        "description": "phone-frame input → vehicle-frame, 5 Hz low-passed model input (see preprocess.py)",
        "gravity_phone_ms2": up.tolist(),
        "forward_hint_phone": fwd_hint.tolist(),
        "basis_rows_fwd_lat_up": np.round(basis, 6).tolist(),
        "t_ms": t_ms.tolist(),
        "lin_acc_phone_ms2": np.round(lin, 6).tolist(),
        "gyro_phone_xyz_deg_s": np.round(gyro, 6).tolist(),
        "expected_model_input": np.round(out, 6).tolist(),
        "window_starts": starts.tolist(),
        "tolerance": 1e-4,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--write-fixtures", action="store_true")
    args = ap.parse_args()
    if args.write_fixtures:
        FIXTURE_PATH.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE_PATH.write_text(json.dumps(_golden()) + "\n")
        print(f"wrote {FIXTURE_PATH}")


if __name__ == "__main__":
    main()
