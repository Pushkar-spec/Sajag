import pytest
from fastapi.testclient import TestClient

from app.cli import create_viewer
from app.main import create_app


@pytest.fixture()
def app(tmp_path):
    return create_app(f"sqlite:///{tmp_path / 'test.db'}")


@pytest.fixture()
def client(app):
    return TestClient(app)


@pytest.fixture()
def fleet(app):
    token, invite = create_viewer(app.state.db, "fleet", "Demo Fleet")
    return {"token": token, "invite": invite, "auth": {"Authorization": f"Bearer {token}"}}


@pytest.fixture()
def register(client):
    def _register(name="Ravi", fleet_code=None):
        body = {"display_name": name, "language": "hi"}
        if fleet_code:
            body["fleet_code"] = fleet_code
        r = client.post("/api/v1/devices/register", json=body)
        assert r.status_code == 201, r.text
        data = r.json()
        return {"id": data["device_id"], "headers": {"X-Device-Key": data["device_key"]}}

    return _register
