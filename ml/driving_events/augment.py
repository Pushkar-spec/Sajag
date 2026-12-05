"""Label-preserving augmentation for vehicle-frame IMU windows (numpy, train split only)."""

from __future__ import annotations

import numpy as np


def augment(w: np.ndarray, rng: np.random.Generator, max_yaw_deg: float = 15.0) -> np.ndarray:
    """One random variant of a ``(100, 6)`` window.

    - Yaw misalignment of the mount (rotates fwd/lat for both acc and gyro).
    - Left/right mirror (all Sajag classes are direction-free): negates a_lat, w_fwd, w_up.
    - Amplitude scale 0.8–1.2 and small Gaussian sensor noise.
    """
    w = w.copy()
    th = np.deg2rad(rng.uniform(-max_yaw_deg, max_yaw_deg))
    c, s = np.cos(th), np.sin(th)
    for f, lat in ((0, 1), (3, 4)):
        a, b = w[:, f].copy(), w[:, lat].copy()
        w[:, f], w[:, lat] = c * a - s * b, s * a + c * b
    if rng.random() < 0.5:
        w[:, [1, 3, 5]] *= -1
    w *= rng.uniform(0.8, 1.2)
    w[:, :3] += rng.normal(0, 0.01, (len(w), 3))
    w[:, 3:] += rng.normal(0, 0.5, (len(w), 3))
    return w.astype(np.float32)
