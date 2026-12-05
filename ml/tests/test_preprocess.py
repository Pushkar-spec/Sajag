import json

import numpy as np

from driving_events.preprocess import (
    CLASSES,
    FIXTURE_PATH,
    HOP,
    WINDOW,
    _golden,
    lowpass,
    resample,
    rules_baseline,
    vehicle_basis,
    windows,
)


def test_lowpass_matches_app_step():
    # Same recurrence as LowPass.step in app/src/pipeline/motion/axis.ts.
    t = np.array([0.0, 20.0, 40.0, 70.0])
    x = np.array([1.0, 0.0, 2.0, -1.0])
    rc = 1 / (2 * np.pi * 5.0)
    y = [1.0]
    for i in range(1, 4):
        dt = (t[i] - t[i - 1]) / 1000
        y.append(y[-1] + dt / (rc + dt) * (x[i] - y[-1]))
    assert np.allclose(lowpass(t, x), y)


def test_vehicle_basis_is_orthonormal_and_right_handed():
    b = vehicle_basis(np.array([0.3, 9.5, 1.2]), np.array([0.0, 0.1, -1.0]))
    assert np.allclose(b @ b.T, np.eye(3), atol=1e-9)
    assert np.allclose(np.cross(b[2], b[0]), b[1])  # lateral = up × forward


def test_resample_and_windows():
    t = np.sort(np.random.default_rng(0).uniform(0, 10, 900))
    grid, x = resample(t, np.stack([t, -t], 1))
    assert np.allclose(np.diff(grid), 0.02)
    assert np.allclose(x[:, 0], grid)
    w, starts = windows(x)
    assert w.shape[1:] == (WINDOW, 2)
    assert np.all(np.diff(starts) == HOP)


def test_rules_baseline():
    w = np.zeros((WINDOW, 6), np.float32)
    assert CLASSES[rules_baseline(w)] == "normal"
    w[30:60, 0] = -0.5
    assert CLASSES[rules_baseline(w)] == "harsh_brake"
    w[:] = 0
    w[10:40, 1] = 0.5
    w[50:80, 1] = -0.5
    assert CLASSES[rules_baseline(w)] == "swerve"


def test_golden_fixture_is_current():
    stored = json.loads(FIXTURE_PATH.read_text())
    fresh = json.loads(json.dumps(_golden()))
    assert np.allclose(stored["expected_model_input"], fresh["expected_model_input"], atol=1e-6)
