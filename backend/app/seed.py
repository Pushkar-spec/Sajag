"""Seeds a demo fleet for the dashboard: drivers, 30 days of trips, events and one open SOS.
All data is synthetic (no real drivers). Prints the viewer token once.

    python -m app.seed            # uses DATABASE_URL
"""

import json
import random
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import select

from .auth import hash_secret, new_secret
from .cli import create_viewer
from .config import get_settings
from .db import Database, Device, DriverProfile, Event, Link, Sos, Trip, Viewer, utcnow
from .models import DriverProfileIn
from .services.geo import cell_key, round_coord
from .services.profile import IST

DRIVERS = ["Ravi K.", "Anita S.", "Mohammed I.", "Lakshmi R.", "Gurpreet S."]
# Bengaluru junctions where harsh events cluster (synthetic hotspots).
HOTSPOTS = [(12.9172, 77.6229), (12.9592, 77.6974), (13.0358, 77.5970), (12.9763, 77.5713)]
WEIGHTS = {
    "harsh_brake": 4,
    "rapid_accel": 2,
    "sharp_turn": 2,
    "swerve": 1,
    "speeding": 3,
    "long_blink": 2,
    "yawn": 2,
    "phone_use": 1,
    "lane_weave": 1,
    "rash_driving": 1,
}
FATIGUE = {"long_blink", "yawn", "lane_weave", "microsleep", "head_nod"}
PENALTY = {
    "harsh_brake": 2,
    "rapid_accel": 2,
    "sharp_turn": 2,
    "swerve": 3,
    "long_blink": 2,
    "microsleep": 5,
    "rash_driving": 5,
    "phone_use": 3,
    "lane_weave": 2,
}


def _learned(rnd: random.Random, i: int, now) -> DriverProfileIn:
    """A plausible on-phone learned profile for demo driver i (later drivers are riskier)."""
    drive = [0.0] * 24
    signs = [0.0] * 24
    for h in (7, 9, 13, 18, 22):
        drive[h] = round(rnd.uniform(150, 400), 1)
        signs[h] = round(rnd.uniform(0, 1.5) * (i + 1) * (3 if h == 22 else 1), 1)
    return DriverProfileIn(
        trips=rnd.randint(15, 25),
        driving_hours=round(sum(drive) / 60, 1),
        updated_at=now,
        ear_open=round(rnd.uniform(0.27, 0.33), 3),
        ear_closed_threshold=round(rnd.uniform(0.18, 0.22), 3),
        mar_closed=round(rnd.uniform(0.05, 0.12), 3),
        perclos_normal=round(rnd.uniform(0.04, 0.08), 3),
        tiring_onset_min=round(rnd.uniform(140, 160) - 20 * i, 0),
        risky_hours=[22] if i >= 2 else [],
        fatigue_by_hour=signs,
        driving_min_by_hour=drive,
        harsh_per_hour=round(0.4 + 0.8 * i, 1),
        speeding_min_per_hour=round(0.5 + 1.5 * i, 1),
        distraction_per_hour=round(0.2 + 0.4 * i, 1),
        fatigue_per_hour=round(0.3 + 0.5 * i, 1),
        safety_avg=round(95 - 7 * i, 1),
    )


def seed(db: Database, days: int = 30, rnd: random.Random | None = None) -> dict:
    rnd = rnd or random.Random(7)
    token, invite = create_viewer(db, "fleet", "Demo Fleet")
    now = utcnow()
    with db.SessionLocal() as s:
        for i, name in enumerate(DRIVERS):
            dev = Device(
                id=str(uuid4()),
                display_name=name,
                language=["hi", "kn", "en"][i % 3],
                key_hash=hash_secret(new_secret()),
                last_seen=now - timedelta(minutes=rnd.randint(1, 600)),
            )
            s.add(dev)
            s.flush()
            viewer = s.scalar(select(Viewer).where(Viewer.invite_code == invite))
            s.add(Link(viewer_id=viewer.id, device_id=dev.id))
            risky = [0.5, 1.0, 2.0, 3.0, 4.5][i]  # later drivers are riskier
            for d in range(days, 0, -1):
                if rnd.random() < 0.3:
                    continue
                # Trip start hours are India time, so the dashboard's hour-of-day chart reads naturally.
                start = (
                    (now - timedelta(days=d))
                    .astimezone(IST)
                    .replace(hour=rnd.choice([7, 9, 13, 18, 22]), minute=rnd.randint(0, 59))
                    .astimezone(now.tzinfo)
                )
                dur = rnd.uniform(20, 120)
                trip = Trip(id=str(uuid4()), device_id=dev.id, started_at=start)
                s.add(trip)
                s.flush()
                counts: dict[str, int] = {}
                n_events = int(rnd.expovariate(1 / (3 * risky)))
                # Night trips (22:00 IST) bring more tiredness signs, so risky hours show up.
                night = start.astimezone(IST).hour >= 22 or start.astimezone(IST).hour < 5
                weights = [w * (4 if night and k in FATIGUE else 1) for k, w in WEIGHTS.items()]
                if night:
                    n_events = int(n_events * 1.5) + 2
                for _ in range(n_events):
                    etype = rnd.choices(list(WEIGHTS), weights=weights)[0]
                    lat, lon = rnd.choice(HOTSPOTS)
                    lat, lon = (
                        round_coord(lat + rnd.gauss(0, 0.0004)),
                        round_coord(lon + rnd.gauss(0, 0.0004)),
                    )
                    counts[etype] = counts.get(etype, 0) + 1
                    s.add(
                        Event(
                            id=str(uuid4()),
                            trip_id=trip.id,
                            device_id=dev.id,
                            type=etype,
                            started_at=start + timedelta(minutes=rnd.uniform(0, dur)),
                            duration_ms=rnd.randint(300, 8000),
                            severity=round(rnd.uniform(0.3, 1.0), 2),
                            peak_value=round(-rnd.uniform(0.4, 0.8), 2) if etype == "harsh_brake" else None,
                            risk_score=round(rnd.uniform(20, 80), 1),
                            alert_level=rnd.choice([0, 1, 1, 2]),
                            speed_kmh=round(rnd.uniform(15, 90), 1),
                            lat=lat,
                            lon=lon,
                            cell=cell_key(lat, lon),
                        )
                    )
                hours = dur / 60
                penalty = sum(PENALTY.get(k, 0) * v for k, v in counts.items()) + counts.get("speeding", 0)
                trip.ended_at = start + timedelta(minutes=dur)
                trip.duration_min = round(dur, 1)
                trip.distance_km = round(dur * rnd.uniform(0.3, 0.7), 1)
                trip.avg_risk = round(min(100, 8 + 4 * risky + 2 * n_events / hours**0.5), 1)
                trip.max_risk = round(min(100, trip.avg_risk + rnd.uniform(10, 40)), 1)
                trip.safety_score = round(max(0, min(100, 100 - penalty / max(hours, 0.25))), 1)
                trip.counts_json = json.dumps(counts)
            s.add(DriverProfile(device_id=dev.id, profile_json=_learned(rnd, i, now).model_dump_json()))
            if i == len(DRIVERS) - 1:
                s.add(
                    Sos(
                        id=str(uuid4()),
                        device_id=dev.id,
                        trip_id=trip.id,
                        risk_score=91,
                        reasons_json=json.dumps(["microsleep", "swerve"]),
                        lat=12.97194,
                        lon=77.59369,
                        created_at=now - timedelta(minutes=3),
                    )
                )
        s.commit()
    return {"token": token, "invite": invite}


def main() -> None:
    db = Database(get_settings().database_url)
    db.create_all()
    out = seed(db)
    print(
        f"Demo fleet seeded.\nviewer token (shown once): {out['token']}\nfleet invite code: {out['invite']}"
    )


if __name__ == "__main__":
    main()
