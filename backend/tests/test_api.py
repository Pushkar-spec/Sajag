import uuid

TRIP = str(uuid.uuid4())


def event(trip_id=TRIP, type_="harsh_brake", lat=12.97194, lon=77.59369, **kw):
    e = {
        "id": str(uuid.uuid4()),
        "trip_id": trip_id,
        "type": type_,
        "started_at": "2026-12-05T10:00:00+05:30",
        "duration_ms": 600,
        "severity": 0.6,
        "peak_value": -0.52,
        "risk_score": 45,
        "alert_level": 1,
        "speed_kmh": 42,
        "lat": lat,
        "lon": lon,
    }
    e.update(kw)
    return e


def test_healthz(client):
    r = client.get("/healthz")
    assert r.json()["status"] == "ok" and r.json()["db"] == "ok"


def test_device_key_required(client):
    assert (
        client.post("/api/v1/trips", json={"trip_id": TRIP, "started_at": "2026-12-05T10:00:00Z"}).status_code
        == 401
    )


def test_batch_ingest_is_idempotent_and_rounds_location(client, register, fleet):
    dev = register(fleet_code=fleet["invite"])
    batch = {"events": [event(), event(type_="microsleep")]}
    r1 = client.post("/api/v1/events:batch", json=batch, headers=dev["headers"])
    assert r1.json() == {"accepted": 2, "duplicates": 0}
    r2 = client.post("/api/v1/events:batch", json=batch, headers=dev["headers"])
    assert r2.json() == {"accepted": 0, "duplicates": 2}
    evs = client.get(f"/api/v1/trips/{TRIP}/events", headers=fleet["auth"]).json()
    assert len(evs) == 2
    assert evs[0]["lat"] == 12.972 and evs[0]["lon"] == 77.594


def test_media_fields_are_rejected(client, register):
    dev = register()
    bad = event(frame="data:image/jpeg;base64,AAAA")
    r = client.post("/api/v1/events:batch", json={"events": [bad]}, headers=dev["headers"])
    assert r.status_code == 422


def test_trip_summary_and_trend(client, register, fleet):
    dev = register(fleet_code=fleet["invite"])
    trip = str(uuid.uuid4())
    started = "2026-12-05T10:00:00+05:30"
    assert client.post(
        "/api/v1/trips", json={"trip_id": trip, "started_at": started}, headers=dev["headers"]
    ).json() == {
        "trip_id": trip,
        "status": "open",
    }
    summary = {
        "trip_id": trip,
        "ended_at": "2026-12-05T11:00:00+05:30",
        "distance_km": 32.5,
        "duration_min": 60,
        "avg_risk": 22,
        "max_risk": 71,
        "counts": {"harsh_brake": 2},
        "safety_score": 88,
    }
    r = client.post(f"/api/v1/trips/{trip}/summary", json=summary, headers=dev["headers"])
    assert r.json() == {"status": "closed"}
    trips = client.get(f"/api/v1/drivers/{dev['id']}/trips", headers=fleet["auth"]).json()
    assert trips[0]["safety_score"] == 88 and trips[0]["counts"] == {"harsh_brake": 2}


def test_viewers_only_see_linked_drivers(client, register, fleet, app):
    from app.cli import create_viewer

    linked = register("Linked", fleet_code=fleet["invite"])
    other = register("Other")
    names = [d["display_name"] for d in client.get("/api/v1/drivers", headers=fleet["auth"]).json()]
    assert names == ["Linked"]
    assert client.get(f"/api/v1/drivers/{other['id']}/trips", headers=fleet["auth"]).status_code == 404
    # A family viewer with no links sees nothing.
    token, _ = create_viewer(app.state.db, "family", "Family")
    assert client.get("/api/v1/drivers", headers={"Authorization": f"Bearer {token}"}).json() == []
    assert linked["id"] != other["id"]


def test_device_cannot_write_another_devices_trip(client, register):
    a, b = register("A"), register("B")
    client.post("/api/v1/events:batch", json={"events": [event()]}, headers=a["headers"])
    r = client.post("/api/v1/events:batch", json={"events": [event()]}, headers=b["headers"])
    assert r.status_code == 404


def test_sos_flow(client, register, fleet):
    dev = register(fleet_code=fleet["invite"])
    trip = str(uuid.uuid4())
    sos = {"id": str(uuid.uuid4()), "trip_id": trip, "risk_score": 91, "reasons": ["microsleep", "swerve"]}
    r = client.post("/api/v1/sos", json=sos, headers=dev["headers"])
    assert r.json() == {"status": "delivered", "notified": 1}
    client.post("/api/v1/sos", json=sos, headers=dev["headers"])  # re-send: no duplicate
    open_ = client.get("/api/v1/sos/open", headers=fleet["auth"]).json()
    assert len(open_) == 1 and open_[0]["reasons"] == ["microsleep", "swerve"]
    assert client.post(f"/api/v1/sos/{sos['id']}/ack", headers=fleet["auth"]).json() == {
        "status": "acknowledged"
    }
    assert client.get("/api/v1/sos/open", headers=fleet["auth"]).json() == []


def test_hotspots_need_three_distinct_drivers(client, register, fleet):
    devs = [register(f"D{i}") for i in range(3)]
    for d in devs[:2]:
        trip = str(uuid.uuid4())
        client.post("/api/v1/events:batch", json={"events": [event(trip_id=trip)]}, headers=d["headers"])
    bbox = {"bbox": "77.5,12.9,77.7,13.0"}
    assert client.get("/api/v1/hotspots", params=bbox, headers=fleet["auth"]).json() == []
    trip = str(uuid.uuid4())
    client.post("/api/v1/events:batch", json={"events": [event(trip_id=trip)]}, headers=devs[2]["headers"])
    cells = client.get("/api/v1/hotspots", params=bbox, headers=fleet["auth"]).json()
    assert cells == [{"lat": 12.972, "lon": 77.594, "harsh_events": 3, "distinct_drivers": 3}]


def test_right_to_erase(client, register, fleet):
    dev = register(fleet_code=fleet["invite"])
    client.post(
        "/api/v1/events:batch", json={"events": [event(trip_id=str(uuid.uuid4()))]}, headers=dev["headers"]
    )
    assert client.delete("/api/v1/devices/me", headers=dev["headers"]).json() == {"status": "deleted"}
    assert client.get("/api/v1/drivers", headers=fleet["auth"]).json() == []


def test_demo_seed_powers_the_dashboard(app, client):
    from app.seed import seed

    out = seed(app.state.db, days=10)
    auth = {"Authorization": f"Bearer {out['token']}"}
    drivers = client.get("/api/v1/drivers", headers=auth).json()
    assert len(drivers) == 5
    assert sum(d["open_sos"] for d in drivers) == 1
    trend = client.get(f"/api/v1/drivers/{drivers[0]['device_id']}/trend?days=30", headers=auth).json()
    assert trend and all(0 <= (p["safety_score"] or 0) <= 100 for p in trend)
    cells = client.get("/api/v1/hotspots", params={"bbox": "77.4,12.8,77.8,13.1"}, headers=auth).json()
    assert cells and all(c["distinct_drivers"] >= 3 for c in cells)


def test_database_url_normalisation(monkeypatch):
    from app.config import get_settings, normalize_db_url

    assert normalize_db_url("postgres://u:p@h:5432/d") == "postgresql+psycopg://u:p@h:5432/d"
    assert normalize_db_url("sqlite:///./x.db") == "sqlite:///./x.db"
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.setenv("VERCEL", "1")
    assert get_settings().database_url == "sqlite:////tmp/sajag.db"
