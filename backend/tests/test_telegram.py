"""Telegram SOS alerts, with a fake Bot API (no network)."""

import uuid

import pytest

from app.services.telegram import TelegramError


class FakeBot:
    secret = "s3cret"

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self._username = None
        self._webhook_ok_for = None
        self.webhook_url = ""
        self.fail_sends = False

    def call(self, method, payload):
        self.calls.append((method, payload))
        if method == "getMe":
            return {"username": "SajagSosBot"}
        if method == "getWebhookInfo":
            return {"url": self.webhook_url}
        if method == "setWebhook":
            self.webhook_url = payload["url"]
            return True
        if method in ("sendMessage", "sendLocation") and self.fail_sends:
            raise TelegramError(f"{method}: HTTP 403 Forbidden: bot was blocked by the user")
        return {}

    def sent(self, method="sendMessage"):
        return [p for m, p in self.calls if m == method]


@pytest.fixture()
def bot(app):
    b = FakeBot()
    app.state.telegram = b
    return b


def start(client, chat_id, text, secret="s3cret", name="Asha"):
    update = {
        "update_id": 1,
        "message": {
            "message_id": 1,
            "chat": {"id": chat_id, "type": "private"},
            "from": {"id": chat_id, "first_name": name},
            "text": text,
        },
    }
    return client.post(
        "/api/v1/telegram/webhook", json=update, headers={"X-Telegram-Bot-Api-Secret-Token": secret}
    )


def invite_code(client, dev):
    r = client.post("/api/v1/devices/me/telegram/invite", headers=dev["headers"])
    assert r.status_code == 200, r.text
    url = r.json()["url"]
    assert url.startswith("https://t.me/SajagSosBot?start=")
    return url.split("start=")[1]


def sos(client, dev, sos_id=None, lat=12.97161, lon=77.59456):
    body = {
        "id": sos_id or str(uuid.uuid4()),
        "trip_id": str(uuid.uuid4()),
        "risk_score": 91.4,
        "reasons": ["microsleep", "swerve"],
        "lat": lat,
        "lon": lon,
    }
    r = client.post("/api/v1/sos", json=body, headers=dev["headers"])
    assert r.status_code == 200, r.text
    return r.json(), body


def test_off_without_token(client, register):
    dev = register()
    assert client.post("/api/v1/devices/me/telegram/invite", headers=dev["headers"]).status_code == 503
    assert sos(client, dev)[0] == {"status": "delivered", "notified": 0}


def test_invite_sets_webhook_once(client, register, bot):
    dev = register()
    invite_code(client, dev)
    invite_code(client, dev)
    assert [m for m, _ in bot.calls].count("setWebhook") == 1
    assert bot.webhook_url.endswith("/api/v1/telegram/webhook")
    assert (
        "setWebhook",
        {
            "url": bot.webhook_url,
            "secret_token": "s3cret",
            "allowed_updates": ["message"],
            "drop_pending_updates": True,
        },
    ) in bot.calls


def test_contact_opts_in_and_gets_the_sos_with_location(client, register, bot):
    dev = register("Ravi")
    code = invite_code(client, dev)
    assert start(client, 111, f"/start {code}").json() == {"ok": True}
    assert "Ravi" in bot.sent()[-1]["text"] and bot.sent()[-1]["chat_id"] == 111
    contacts = client.get("/api/v1/devices/me/telegram/contacts", headers=dev["headers"]).json()
    assert [c["name"] for c in contacts] == ["Asha"]

    res, body = sos(client, dev)
    assert res == {"status": "delivered", "notified": 1}
    alert = bot.sent()[-1]
    assert alert["chat_id"] == 111
    assert "SAJAG SOS" in alert["text"] and "Ravi" in alert["text"] and "risk 91/100" in alert["text"]
    assert "eyes closed (microsleep), swerving" in alert["text"]
    assert "https://maps.google.com/?q=12.97161,77.59456" in alert["text"]
    assert bot.sent("sendLocation") == [{"chat_id": 111, "latitude": 12.97161, "longitude": 77.59456}]

    # The phone re-sends the same SOS after a network error: no second message.
    n = len(bot.sent())
    client.post("/api/v1/sos", json=body, headers=dev["headers"])
    assert len(bot.sent()) == n


def test_webhook_rejects_a_wrong_secret(client, register, bot):
    dev = register()
    code = invite_code(client, dev)
    assert start(client, 111, f"/start {code}", secret="nope").status_code == 403
    assert client.get("/api/v1/devices/me/telegram/contacts", headers=dev["headers"]).json() == []


def test_bad_or_expired_code_and_stop(client, register, bot, app):
    dev = register("Ravi")
    start(client, 222, "/start not-a-code")
    assert "expired or is not valid" in bot.sent()[-1]["text"]
    code = invite_code(client, dev)
    start(client, 222, f"/start {code}")
    start(client, 222, f"/start {code}")  # pressing Start twice links once
    assert len(client.get("/api/v1/devices/me/telegram/contacts", headers=dev["headers"]).json()) == 1
    start(client, 222, "/stop")
    assert "Stopped" in bot.sent()[-1]["text"]
    assert client.get("/api/v1/devices/me/telegram/contacts", headers=dev["headers"]).json() == []
    assert sos(client, dev)[0]["notified"] == 0


def test_contacts_are_per_driver_and_removable(client, register, bot):
    ravi, meena = register("Ravi"), register("Meena")
    start(client, 1, f"/start {invite_code(client, ravi)}")
    start(client, 2, f"/start {invite_code(client, meena)}")
    sos(client, ravi)
    assert [p["chat_id"] for p in bot.sent() if "SAJAG SOS" in p["text"]] == [1]
    assert client.delete("/api/v1/devices/me/telegram/contacts", headers=ravi["headers"]).json() == {
        "status": "removed"
    }
    assert sos(client, ravi)[0]["notified"] == 0


def test_a_failing_telegram_never_breaks_the_sos(client, register, bot):
    dev = register()
    start(client, 5, f"/start {invite_code(client, dev)}")
    bot.fail_sends = True
    assert sos(client, dev)[0] == {"status": "delivered", "notified": 0}


def test_group_chats_and_other_text_are_ignored_safely(client, register, bot):
    dev = register()
    code = invite_code(client, dev)
    update = {"message": {"chat": {"id": -100, "type": "group"}, "text": f"/start {code}"}}
    r = client.post(
        "/api/v1/telegram/webhook", json=update, headers={"X-Telegram-Bot-Api-Secret-Token": "s3cret"}
    )
    assert r.json() == {"ok": True}
    assert client.get("/api/v1/devices/me/telegram/contacts", headers=dev["headers"]).json() == []
    assert client.post(
        "/api/v1/telegram/webhook",
        json={"edited_message": {}},
        headers={"X-Telegram-Bot-Api-Secret-Token": "s3cret"},
    ).json() == {"ok": True}


def test_at_most_five_contacts(client, register, bot):
    dev = register("Ravi")
    code = invite_code(client, dev)
    for chat in range(1, 7):
        start(client, chat, f"/start {code}")
    assert len(client.get("/api/v1/devices/me/telegram/contacts", headers=dev["headers"]).json()) == 5
    assert "already has 5" in bot.sent()[-1]["text"]


def test_erasing_the_device_removes_its_contacts(client, register, bot, app):
    from sqlalchemy import func, select

    from app.db import TelegramContact

    dev = register()
    start(client, 9, f"/start {invite_code(client, dev)}")
    client.delete("/api/v1/devices/me", headers=dev["headers"])
    with app.state.db.SessionLocal() as s:
        assert s.scalar(select(func.count()).select_from(TelegramContact)) == 0
