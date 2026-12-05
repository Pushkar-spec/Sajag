import numpy as np

from driving_events.generic_csv import trip_to_vehicle
from driving_events.preprocess import G_MS2


def _rotation(rng):
    q = rng.normal(size=4)
    q /= np.linalg.norm(q)
    w, x, y, z = q
    return np.array(
        [
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ]
    )


def test_recovers_vehicle_frame_from_any_mount():
    rng = np.random.default_rng(3)
    fs, n = 50, 50 * 120
    t = np.arange(n) / fs
    fwd = np.zeros(n)
    lat = np.zeros(n)
    yaw = np.zeros(n)  # deg/s
    for s in (10, 40, 70, 100):  # accelerations and brakings in a straight line
        fwd[s * fs : (s + 3) * fs] = 0.25 * G_MS2
        fwd[(s + 8) * fs : (s + 10) * fs] = -0.35 * G_MS2
    for s, sign in ((25, 1), (55, -1), (85, 1)):  # turns: lateral = v·ω, same sign as yaw
        yaw[s * fs : (s + 4) * fs] = sign * 20.0
        lat[s * fs : (s + 4) * fs] = sign * 0.3 * G_MS2
    veh = np.stack([fwd, lat, np.zeros(n)], 1) + rng.normal(0, 0.05, (n, 3))
    gyr_v = np.stack([np.zeros(n), np.zeros(n), yaw], 1)
    r = _rotation(rng)  # vehicle → phone
    acc_phone = veh @ r.T + (r @ np.array([0, 0, G_MS2]))
    gyr_phone = gyr_v @ r.T
    _, x = trip_to_vehicle(t, acc_phone, gyr_phone, includes_gravity=True)
    m = len(x)
    assert np.corrcoef(x[:, 0], fwd[:m])[0, 1] > 0.9
    assert np.corrcoef(x[:, 1], lat[:m])[0, 1] > 0.9
    assert np.corrcoef(x[:, 5], yaw[:m])[0, 1] > 0.95
