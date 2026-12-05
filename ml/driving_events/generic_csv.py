"""Adapter for phone-frame driving recordings in CSV (for example the Mendeley "Driver Behavior
Detection Using Smartphone" dataset, or the team's own recordings).

The Mendeley file layout could not be inspected from the build environment, so this adapter is
driven by a small JSON config instead of hard-coded column names. Inspect the CSV header first
(the Colab notebook prints it), then write the config, for example::

    {
      "time_col": "timestamp", "time_unit": "ms",
      "acc_cols": ["accX", "accY", "accZ"], "acc_unit": "ms2", "acc_includes_gravity": true,
      "gyro_cols": ["gyroX", "gyroY", "gyroZ"], "gyro_unit": "rad_s",
      "label_col": "label",
      "label_map": {"normal": "normal", "sudden_braking": "harsh_brake", "sudden_acceleration": "rapid_accel",
                    "sharp_turn": "sharp_turn", "swerve": "swerve"},
      "trip_col": null
    }

Labels not in ``label_map`` are dropped. ``trip_col`` splits one file into several trips; without it
each file is one trip. The phone must stay fixed in the car during a trip (as on a mount).

Vehicle frame: up = mean gravity direction; forward = principal horizontal axis of straight-line
acceleration/braking segments; sign fixed by physics (lateral acceleration v·ω follows yaw rate).
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from .preprocess import CLASSES, FS_HZ, G_MS2, HOP, WINDOW, lowpass, resample, vehicle_basis, windows

_TIME = {"s": 1.0, "ms": 1e-3, "us": 1e-6, "ns": 1e-9}


def trip_to_vehicle(t_s: np.ndarray, acc: np.ndarray, gyro_deg_s: np.ndarray, includes_gravity: bool):
    """Phone-frame trip → (grid seconds, (N, 6) model channels). ``acc`` in m/s²."""
    grid, a = resample(t_s, acc)
    _, g = resample(t_s, gyro_deg_s, grid=grid)
    t_ms = grid * 1000.0
    if includes_gravity:
        # The phone is fixed for the whole trip, so gravity is the trip's mean reading (a car's
        # own acceleration averages out); a short low-pass would swallow long brakings.
        grav = a.mean(0)
        up = grav
        lin = a - grav
    else:
        up = np.array([0.0, 0.0, 1.0])  # unknown: assume flat phone; prefer data with gravity
        lin = a
    up = up / np.linalg.norm(up)
    yaw = g @ up
    h = lin - np.outer(lin @ up, up)
    h_lp = lowpass(t_ms, h, 1.0)
    straight = (np.linalg.norm(h_lp, axis=1) > 0.08 * G_MS2) & (np.abs(lowpass(t_ms, yaw, 1.0)) < 2.0)
    if straight.sum() > FS_HZ:  # at least 1 s of straight-line anchors
        v = h_lp[straight]
        _, _, vt = np.linalg.svd(v, full_matrices=False)
        fwd_hint = vt[0]
    else:
        fwd_hint = np.array([0.0, 0.0, -1.0])  # the app's default portrait-mount assumption
    basis = vehicle_basis(up, fwd_hint)

    def project(b: np.ndarray) -> np.ndarray:
        return lowpass(t_ms, np.concatenate([(lin @ b.T) / G_MS2, g @ b.T], axis=1)).astype(np.float32)

    x = project(basis)
    turning = np.abs(x[:, 5]) > 5.0
    if np.sum(x[turning, 1] * x[turning, 5]) < 0:
        basis = basis * np.array([[-1.0], [-1.0], [1.0]])
        x = project(basis)
    return grid, x


def _label_windows(grid: np.ndarray, x: np.ndarray, t_s: np.ndarray, labels: np.ndarray):
    lab_idx = np.searchsorted(t_s, grid).clip(0, len(labels) - 1)
    per_sample = labels[lab_idx]
    w, starts = windows(x, WINDOW, HOP)
    y = np.full(len(w), -1, int)
    for k, s in enumerate(starts):
        vals, counts = np.unique(per_sample[s : s + WINDOW], return_counts=True)
        best = counts.argmax()
        if vals[best] >= 0 and counts[best] >= WINDOW // 2:
            y[k] = vals[best]
    keep = y >= 0
    return w[keep], y[keep]


def load_trips(paths: list[Path], cfg: dict) -> dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]]:
    out = {}
    for p in paths:
        df = pd.read_csv(p)
        groups = df.groupby(cfg["trip_col"]) if cfg.get("trip_col") else [(None, df)]
        for key, g in groups:
            g = g.sort_values(cfg["time_col"])
            t = g[cfg["time_col"]].to_numpy(np.float64) * _TIME[cfg.get("time_unit", "s")]
            t = t - t[0]
            acc = g[cfg["acc_cols"]].to_numpy(np.float64) * (G_MS2 if cfg.get("acc_unit") == "g" else 1.0)
            gyr = g[cfg["gyro_cols"]].to_numpy(np.float64)
            if cfg.get("gyro_unit", "rad_s") == "rad_s":
                gyr = np.rad2deg(gyr)
            lm = {str(k): v for k, v in cfg["label_map"].items()}
            labels = np.array(
                [CLASSES.index(lm[str(v)]) if str(v) in lm else -1 for v in g[cfg["label_col"]]]
            )
            grid, x = trip_to_vehicle(t, acc, gyr, cfg.get("acc_includes_gravity", True))
            w, y = _label_windows(grid + t[0], x, t, labels)
            if len(y):
                name = f"{p.stem}" + (f"_{key}" if key is not None else "")
                out[name] = (w, y, np.zeros(len(y), bool))
    return out
