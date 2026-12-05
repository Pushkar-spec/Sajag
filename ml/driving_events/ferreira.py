"""Loader for Ferreira et al. driverBehaviorDataset (github.com/jair-jr/driverBehaviorDataset).

The trips are recorded in the **earth frame** (``*_terra.csv``: x = east, y = north, z = up), so
the phone's fixed mounting is gone and we have to recover the car's heading to get the
vehicle frame the model expects:

1. Integrate the bias-corrected yaw rate (earth-frame gyro z) into a heading estimate.
2. Re-anchor that heading whenever the car accelerates or brakes in a straight line (the
   horizontal acceleration then lies on the forward axis), keeping the sign that is closest to
   the running estimate, and spread each correction smoothly in time.
3. Fix the remaining global sign with physics, not labels: while turning, the lateral
   acceleration ``v·ω`` must have the same sign as the yaw rate.

Known weakness: re-anchoring only knows the forward *axis*, so a heading error over 90° between
two anchors (for example a long U-turn with gyro drift) can flip the sign of a_fwd for a stretch.

Licence/credit: dataset by Jair Ferreira Júnior et al. (PLOS ONE 2017), see their README.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from .preprocess import CLASSES, FS_HZ, G_MS2, HOP, WINDOW, lowpass, resample, windows

LABEL_MAP = {
    "evento_nao_agressivo": "normal",
    "freada_agressiva": "harsh_brake",
    "aceleracao_agressiva": "rapid_accel",
    "curva_direita_agressiva": "sharp_turn",
    "curva_esquerda_agressiva": "sharp_turn",
    "troca_faixa_direita_agressiva": "swerve",
    "troca_faixa_esquerda_agressiva": "swerve",
}


@dataclass
class Trip:
    trip_id: str
    t_s: np.ndarray  # (N,) seconds since trip start, 50 Hz grid
    x: np.ndarray  # (N, 6) model channels, filtered
    events: list[tuple[str, float, float]]  # (sajag class, start s, end s)
    heading_anchors: int


def _read_sensor(path: Path, t0_ns: int) -> tuple[np.ndarray, np.ndarray]:
    df = pd.read_csv(path)
    t = (df["uptimeNanos"].to_numpy(np.int64) - t0_ns) / 1e9
    return t, df[["x", "y", "z"]].to_numpy(np.float64)


def _wrap(a: np.ndarray) -> np.ndarray:
    return (a + np.pi) % (2 * np.pi) - np.pi


def _mode(x: np.ndarray, span: float = 0.1, bins: int = 400) -> float:
    """Most common value: the gyro bias seen while driving straight (robust to circuits of turns)."""
    h, e = np.histogram(x, bins=np.linspace(-span, span, bins + 1))
    i = int(h.argmax())
    return float((e[i] + e[i + 1]) / 2)


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    d = np.diff(np.concatenate([[0], mask.astype(np.int8), [0]]))
    return list(zip(np.flatnonzero(d == 1), np.flatnonzero(d == -1), strict=True))


def estimate_heading(
    acc_h: np.ndarray,
    yaw_rate: np.ndarray,
    fs: float = FS_HZ,
    min_g: float = 0.08,
    max_yaw_deg_s: float = 2.0,
    min_seg_s: float = 0.6,
) -> tuple[np.ndarray, int]:
    """Heading angle (rad, CCW from east) of the car's forward axis, up to a global sign.

    ``acc_h`` (N, 2) low-passed horizontal linear acceleration in m/s²; ``yaw_rate`` (N,) rad/s,
    low-passed. Anchors are segments of at least ``min_seg_s`` where the car accelerates or
    brakes (``|a_h| > min_g``) while barely rotating, so the acceleration lies on the forward
    axis. Returns the heading and the number of anchor segments.
    """
    bias = _mode(yaw_rate)
    psi = np.cumsum(yaw_rate - bias) / fs
    mag = np.linalg.norm(acc_h, axis=1)
    mask = (mag > min_g * G_MS2) & (np.abs(yaw_rate - bias) < np.deg2rad(max_yaw_deg_s))
    segs = [(a, b) for a, b in _runs(mask) if b - a >= min_seg_s * fs]
    if not segs:
        return psi, 0
    pos, val = [], []
    running = 0.0
    for a, b in segs:
        v = acc_h[a:b].mean(0)
        th = np.arctan2(v[1], v[0])
        # Axis (not direction) error folded into (-π/2, π/2]: braking and accelerating both anchor.
        e = _wrap(2 * (th - (psi[(a + b) // 2] + running))) / 2
        running += e
        pos.append((a + b) / 2)
        val.append(running)
    corr = np.interp(np.arange(len(psi)), pos, val)
    return psi + corr, len(segs)


def load_trip(trip_dir: Path) -> Trip:
    meta = json.loads((trip_dir / "viagem.json").read_text())
    t0 = int(meta["firstCollectionUptimeNanos"])
    ta, acc = _read_sensor(trip_dir / "aceleracaoLinear_terra.csv", t0)
    tg, gyr = _read_sensor(trip_dir / "giroscopio_terra.csv", t0)
    start, end = max(ta[0], tg[0], 0.0), min(ta[-1], tg[-1])
    grid = np.arange(start, end, 1.0 / FS_HZ)
    acc50 = resample(ta, acc, grid=grid)[1]
    gyr50 = resample(tg, gyr, grid=grid)[1]

    t_ms = grid * 1000.0
    acc_lp = lowpass(t_ms, acc50[:, :2], 1.0)  # heavier smoothing just for heading anchors
    yaw_lp = lowpass(t_ms, gyr50[:, 2], 1.0)
    psi, n_anchor = estimate_heading(acc_lp, yaw_lp)

    gt = pd.read_csv(trip_dir / "groundTruth.csv", skipinitialspace=True)
    gt.columns = [c.strip() for c in gt.columns]
    events = [
        (LABEL_MAP[str(r.evento).strip()], float(r.inicio), float(r.fim))
        for r in gt.itertuples()
        if str(r.evento).strip() in LABEL_MAP
    ]

    def to_vehicle(psi_: np.ndarray) -> np.ndarray:
        c, s = np.cos(psi_), np.sin(psi_)
        a_f = acc50[:, 0] * c + acc50[:, 1] * s
        a_l = -acc50[:, 0] * s + acc50[:, 1] * c
        w_f = gyr50[:, 0] * c + gyr50[:, 1] * s
        w_l = -gyr50[:, 0] * s + gyr50[:, 1] * c
        raw = np.stack([a_f / G_MS2, a_l / G_MS2, acc50[:, 2] / G_MS2, w_f, w_l, gyr50[:, 2]], 1)
        raw[:, 3:] = np.rad2deg(raw[:, 3:])  # Android rad/s → browser deg/s
        return lowpass(t_ms, raw).astype(np.float32)

    x = to_vehicle(psi)
    # Physics fixes the global sign without labels: a car's lateral acceleration is v·ω, so with
    # lateral = up × forward it must correlate positively with the yaw rate while turning.
    turning = np.abs(x[:, 5]) > 5.0
    if np.sum(x[turning, 1] * x[turning, 5]) < 0:
        x = to_vehicle(psi + np.pi)
    return Trip(trip_dir.name, grid - grid[0] + start, x, events, n_anchor)


def label_windows(
    trip: Trip, min_overlap_s: float = 1.0, gap_margin_s: float = 1.0
) -> tuple[np.ndarray, np.ndarray]:
    """Windows and labels (index into CLASSES, or -1 for ambiguous windows to drop).

    A window takes the class of the labelled event it overlaps most, if that overlap is at
    least ``min_overlap_s``. Windows at least ``gap_margin_s`` away from every labelled event
    are ordinary driving → ``normal``. Partial overlaps are ambiguous.
    """
    w, starts = windows(trip.x, WINDOW, HOP)
    ws = trip.t_s[starts]
    we = ws + WINDOW / FS_HZ
    y = np.full(len(w), -1, int)
    for k in range(len(w)):
        best, best_ov, near = None, 0.0, False
        for cls, a, b in trip.events:
            ov = max(0.0, min(we[k], b) - max(ws[k], a))
            if ov > best_ov:
                best, best_ov = cls, ov
            if we[k] > a - gap_margin_s and ws[k] < b + gap_margin_s:
                near = True
        if best is not None and best_ov >= min_overlap_s:
            y[k] = CLASSES.index(best)
        elif not near:
            y[k] = CLASSES.index("normal")
    return w, y


def load_dataset(root: Path) -> dict[str, tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """``{trip_id: (windows, labels, is_gap_normal)}`` for every trip folder under ``root``."""
    out = {}
    for d in sorted(p for p in Path(root).rglob("groundTruth.csv")):
        trip = load_trip(d.parent)
        w, y = label_windows(trip)
        keep = y >= 0
        ws = trip.t_s[np.arange(0, len(trip.x) - WINDOW + 1, HOP)][keep]
        in_event = np.array(
            [any(a - 0.5 <= s <= b for c, a, b in trip.events if c == "normal") for s in ws], bool
        )
        out[trip.trip_id] = (w[keep], y[keep], ~in_event & (y[keep] == 0))
    return out
