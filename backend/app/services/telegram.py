"""Telegram Bot API client for SOS alerts (stdlib only, no extra dependency).

Configured by one environment variable, TELEGRAM_BOT_TOKEN (from @BotFather). Without it the
feature is off and nothing is sent. The webhook secret is derived from the token, so there is
nothing else to set; TELEGRAM_WEBHOOK_SECRET overrides it. Never log the token: it is in every URL.
"""

import hashlib
import json
import logging
import os
import urllib.error
import urllib.request
from typing import Any, Protocol

log = logging.getLogger("sajag.telegram")
API = "https://api.telegram.org"
TIMEOUT_S = 4


class TelegramError(Exception):
    """A Bot API call failed (network, HTTP or ok=false). Carries no token."""


class Bot(Protocol):
    secret: str

    def call(self, method: str, payload: dict[str, Any]) -> dict[str, Any]: ...


class Telegram:
    def __init__(self, token: str, secret: str | None = None):
        self._token = token
        self.secret = secret or hashlib.sha256(f"sajag-webhook:{token}".encode()).hexdigest()[:48]
        self._username: str | None = None
        self._webhook_ok_for: str | None = None

    def call(self, method: str, payload: dict[str, Any]) -> dict[str, Any]:
        req = urllib.request.Request(
            f"{API}/bot{self._token}/{method}",
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT_S) as res:
                body = json.loads(res.read())
        except urllib.error.HTTPError as exc:  # Telegram explains errors in the JSON body
            try:
                desc = json.loads(exc.read()).get("description", "")
            except Exception:
                desc = ""
            raise TelegramError(f"{method}: HTTP {exc.code} {desc}".strip()) from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise TelegramError(f"{method}: {type(exc).__name__}") from None
        if not body.get("ok"):
            raise TelegramError(f"{method}: {body.get('description', 'not ok')}")
        return body.get("result") or {}


def from_env() -> Telegram | None:
    token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    return Telegram(token, os.getenv("TELEGRAM_WEBHOOK_SECRET") or None) if token else None


def bot_username(bot: Bot) -> str:
    cached = getattr(bot, "_username", None)
    if cached:
        return cached
    name = bot.call("getMe", {})["username"]
    if hasattr(bot, "_username"):
        bot._username = name  # type: ignore[attr-defined]
    return name


def ensure_webhook(bot: Bot, url: str) -> None:
    """Points the bot's webhook at this server (once per process; cheap check afterwards)."""
    if getattr(bot, "_webhook_ok_for", None) == url:
        return
    info = bot.call("getWebhookInfo", {})
    if info.get("url") != url:
        bot.call(
            "setWebhook",
            {
                "url": url,
                "secret_token": bot.secret,
                "allowed_updates": ["message"],
                "drop_pending_updates": True,
            },
        )
        log.info("telegram webhook set")
    if hasattr(bot, "_webhook_ok_for"):
        bot._webhook_ok_for = url  # type: ignore[attr-defined]


def send(bot: Bot, chat_id: int, text: str) -> bool:
    try:
        bot.call("sendMessage", {"chat_id": chat_id, "text": text, "disable_web_page_preview": True})
        return True
    except TelegramError as exc:
        log.warning("telegram send failed: %s", exc)
        return False


def send_location(bot: Bot, chat_id: int, lat: float, lon: float) -> None:
    try:
        bot.call("sendLocation", {"chat_id": chat_id, "latitude": lat, "longitude": lon})
    except TelegramError as exc:
        log.warning("telegram location failed: %s", exc)
