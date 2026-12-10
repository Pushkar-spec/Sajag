"""Driver profile: phone upload (numbers only) and the dashboard's computed profile."""

import uuid
from datetime import UTC, datetime, timedelta

from app.services.profile import TripRow, risky_hours, safety_trend, spread_minutes


def event(trip_id, type_="harsh_brake", **kw):
    e = {
        "id": str(uuid.uuid4()),
        "trip_id": trip_id,
        "type": type_,
        "started_at": "2026-12-05T10:00:00Z",
        "duration_ms": 600,
        "severity": 0.6,
        "peak_value": None,
        "risk_score": 45,
        "alert_level": 1,
        "speed_kmh": 42,
        "lat": 12.97194,
        "lon": 77.59369,
    }
    e.update(kw)
    return e


def profile_body(**kw):
    body = {
        "trips": 4,
        "driving_hours": 3.5,
        "updated_at": "2026-12-06T10:00:00Z",
        "ear_open": 0.3,
        "ear_closed_threshold": 0.21,
        "mar_closed": 0.1,
        "perclos_normal": 0.06,
        "tiring_onset_min": 95,
        "risky_hours": [22],
        "fatigue_by_hour": [0] * 22 + [4, 0],
        "driving_min_by_hour": [0] * 9 + [120] + [0] * 12 + [60, 0],
        "harsh_per_hour": 1.2,
        "speeding_min_per_hour": 2,
        "distraction_per_hour": 0.5,
        "fatigue_per_hour": 1.1,
        "safety_avg": 84,
    }
    body.update(kw)
    return body


def iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z")


def test_phone_uploads_profile_and_fleet_sees_it(client, register, fleet):
    dev = register(fleet_code=fleet["invite"])
    r = client.put("/api/v1/devices/me/profile", json=profile_body(), headers=dev["headers"])
    assert r.status_code == 200 and r.json() == {"status": "saved"}
    # A second upload replaces the first.
    client.put("/api/v1/devices/me/profile", json=profile_body(trips=5), headers=dev["headers"])
    p = client.get(f"/api/v1/drivers/{dev['id']}/profile", headers=fleet["auth"]).json()
    assert p["learned"]["trips"] == 5 and p["learned"]["risky_hours"] == [22]
    assert p["trips"] == 0 and p["trend"] == "not_enough_data"
    assert p["coaching"] == ["Driving steadily with few risky events. Keep it up."]


def test_profile_rejects_media_and_out_of_range_values(client, register):
    dev = register()
    bad = [
        profile_body(face_crop="data:image/png;base64,AAAA"),
        profile_body(risky_hours=[24]),
        profile_body(fatigue_by_hour=[0] * 23),
        profile_body(ear_open=3),
    ]
    for body in bad:
        assert client.put("/api/v1/devices/me/profile", json=body, headers=dev["headers"]).status_code == 422
    assert client.put("/api/v1/devices/me/profile", json=profile_body()).status_code == 401


def test_profile_is_private_to_linked_viewers(client, register, fleet):
    dev = register()  # not linked to the fleet
    client.put("/api/v1/devices/me/profile", json=profile_body(), headers=dev["headers"])
    assert client.get(f"/api/v1/drivers/{dev['id']}/profile", headers=fleet["auth"]).status_code == 404


def test_profile_from_trips_and_events(client, register, fleet):
    dev = register(fleet_code=fleet["invite"])
    now = datetime.now(UTC)
    for d in range(12):
        trip = str(uuid.uuid4())
        # 16:30 UTC = 22:00 India time; earlier trips scored higher (getting worse).
        start = (now - timedelta(days=d + 1)).replace(hour=16, minute=30, second=0, microsecond=0)
        h = dev["headers"]
        client.post("/api/v1/trips", json={"trip_id": trip, "started_at": iso(start)}, headers=h)
        evs = [
            event(trip_id=trip, type_="yawn", started_at=iso(start + timedelta(minutes=10))),
            event(trip_id=trip, type_="harsh_brake", started_at=iso(start + timedelta(minutes=20))),
            event(trip_id=trip, type_="rash_driving", started_at=iso(start + timedelta(minutes=21))),
            event(trip_id=trip, type_="phone_use", started_at=iso(start + timedelta(minutes=25))),
            event(trip_id=trip, type_="break_reminder", started_at=iso(start + timedelta(minutes=30))),
        ]
        assert client.post("/api/v1/events:batch", json={"events": evs}, headers=h).status_code == 200
        summary = {
            "trip_id": trip,
            "ended_at": iso(start + timedelta(minutes=45)),
            "distance_km": 30,
            "duration_min": 45,
            "avg_risk": 20,
            "max_risk": 60,
            "counts": {"yawn": 1, "harsh_brake": 1, "rash_driving": 1, "phone_use": 1},
            "safety_score": 70 + 2 * d,
        }
        assert client.post(f"/api/v1/trips/{trip}/summary", json=summary, headers=h).status_code == 200
    p = client.get(f"/api/v1/drivers/{dev['id']}/profile", headers=fleet["auth"]).json()
    assert p["trips"] == 12 and p["distance_km"] == 360 and p["driving_hours"] == 9
    habits = {x["key"]: x for x in p["habits"]}
    assert habits["rash"]["count"] == 12 and habits["rash"]["per_100km"] == 3.3
    assert habits["distraction"]["count"] == 12 and habits["fatigue"]["count"] == 12
    assert habits["harsh"]["per_hour"] == round(12 / 9, 2)
    assert "break_reminder" not in p["top_risks"]
    assert p["fatigue_by_hour"][22] == 12 and sum(p["fatigue_by_hour"]) == 12
    assert p["driving_min_by_hour"][22] == 12 * 45
    # All driving is at 22:00, so no hour stands out against the rest of the day.
    assert p["risky_hours"] == []
    assert p["trend"] == "worsening" and p["safety_recent"] < p["safety_previous"]
    assert any("rashly" in c for c in p["coaching"]) and len(p["coaching"]) <= 3
    assert p["learned"] is None


def test_new_event_types_are_accepted_but_alert_types_stay_out_of_the_trend(client, register, fleet):
    dev = register(fleet_code=fleet["invite"])
    trip = str(uuid.uuid4())
    types = ("rash_driving", "phone_use", "lane_weave", "break_reminder")
    evs = [event(trip_id=trip, type_=t) for t in types]
    r = client.post("/api/v1/events:batch", json={"events": evs}, headers=dev["headers"])
    assert r.json() == {"accepted": 4, "duplicates": 0}
    trend = client.get(f"/api/v1/drivers/{dev['id']}/trend?days=365", headers=fleet["auth"]).json()
    assert sum(p["events"] for p in trend) == 3


def test_erasing_the_device_erases_its_profile(client, register, app):
    from app.db import DriverProfile

    dev = register()
    client.put("/api/v1/devices/me/profile", json=profile_body(), headers=dev["headers"])
    client.delete("/api/v1/devices/me", headers=dev["headers"])
    with app.state.db.SessionLocal() as s:
        assert s.get(DriverProfile, dev["id"]) is None


def test_rules():
    start = datetime(2026, 12, 5, 16, 15, tzinfo=UTC)  # 21:45 India time
    mins = spread_minutes(start, 30)
    assert mins[21] == 15 and mins[22] == 15 and sum(mins) == 30
    drive, signs = [0.0] * 24, [0] * 24
    drive[9], drive[15], drive[22] = 120, 60, 10
    signs[9], signs[15], signs[22] = 1, 4, 2
    assert risky_hours(drive, signs) == [15]  # 22:00 has too little driving to judge
    rows = [TripRow(start, 30, 10, s) for s in (90, 90, 90, 90, 90, 80, 80, 80, 80, 80)]
    assert safety_trend(rows)[2] == "improving"
    assert safety_trend(rows[:5])[2] == "not_enough_data"


def test_demo_seed_has_profiles(app, client):
    from app.seed import seed

    out = seed(app.state.db, days=30)
    auth = {"Authorization": f"Bearer {out['token']}"}
    drivers = client.get("/api/v1/drivers", headers=auth).json()
    profiles = [client.get(f"/api/v1/drivers/{d['device_id']}/profile", headers=auth).json() for d in drivers]
    assert all(p["learned"] is not None and p["trips"] > 0 for p in profiles)
    assert all(len(p["fatigue_by_hour"]) == 24 and p["coaching"] for p in profiles)
