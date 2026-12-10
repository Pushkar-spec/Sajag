"""Telegram SOS alerts (opt-in by the contact).

1. The driver's phone asks for an invite link (POST /devices/me/telegram/invite) and shares it.
2. A contact opens it and presses Start; Telegram sends "/start <code>" to our webhook, and the
   contact is linked to that driver. "/stop" unlinks them from every driver.
3. On SOS, phone.py calls `notify_sos`, which messages every linked contact with a map pin.

Without TELEGRAM_BOT_TOKEN the endpoints answer 503 and SOS sends nothing. Contacts store only
the chat id and first name; they are deleted with the device (right to erase).
"""

import logging
import os
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Request, status
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..auth import current_device, get_session
from ..db import Device, Sos, TelegramContact, TelegramInvite, utcnow
from ..models import StatusOut, TelegramContactOut, TelegramInviteOut
from ..services.telegram import Bot, TelegramError, bot_username, ensure_webhook, send, send_location

log = logging.getLogger("sajag.telegram")
router = APIRouter(prefix="/api/v1", tags=["telegram"])

INVITE_TTL = timedelta(days=7)
MAX_CONTACTS_PER_DEVICE = 5
MAX_SOS_ALERTS_PER_HOUR = 6
REASON_TEXT = {
    "microsleep": "eyes closed (microsleep)",
    "long_blink": "long blinks",
    "yawn": "yawning",
    "head_nod": "head nodding",
    "look_away": "looking away",
    "face_lost": "face not visible",
    "harsh_brake": "harsh braking",
    "rapid_accel": "rapid acceleration",
    "sharp_turn": "sharp turn",
    "swerve": "swerving",
    "speeding": "speeding",
    "rash_driving": "rash driving",
    "phone_use": "phone use while moving",
    "lane_weave": "lane weaving",
}


def get_bot(request: Request) -> Bot | None:
    return request.app.state.telegram


def require_bot(bot: Bot | None = Depends(get_bot)) -> Bot:
    if bot is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Telegram alerts are not set up on this server"
        )
    return bot


def webhook_url(request: Request) -> str:
    base = os.getenv("PUBLIC_API_URL")
    if not base:
        host = request.headers.get("x-forwarded-host") or request.url.netloc
        proto = request.headers.get("x-forwarded-proto") or request.url.scheme
        base = f"{proto}://{host}"
    return f"{base.rstrip('/')}/api/v1/telegram/webhook"


@router.post("/devices/me/telegram/invite", response_model=TelegramInviteOut)
def invite(
    request: Request,
    dev: Device = Depends(current_device),
    s: Session = Depends(get_session),
    bot: Bot = Depends(require_bot),
) -> TelegramInviteOut:
    try:
        ensure_webhook(bot, webhook_url(request))
        username = bot_username(bot)
    except TelegramError as exc:
        log.warning("telegram setup failed: %s", exc)
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, "Telegram is not reachable; check the bot token"
        ) from None
    s.execute(delete(TelegramInvite).where(TelegramInvite.expires_at < utcnow()))
    code = secrets.token_urlsafe(16)  # 22 chars of [A-Za-z0-9_-], allowed in a /start parameter
    expires = utcnow() + INVITE_TTL
    s.add(TelegramInvite(code=code, device_id=dev.id, expires_at=expires))
    s.commit()
    return TelegramInviteOut(url=f"https://t.me/{username}?start={code}", bot=username, expires_at=expires)


@router.get("/devices/me/telegram/contacts", response_model=list[TelegramContactOut])
def contacts(
    dev: Device = Depends(current_device), s: Session = Depends(get_session)
) -> list[TelegramContactOut]:
    rows = s.scalars(
        select(TelegramContact)
        .where(TelegramContact.device_id == dev.id)
        .order_by(TelegramContact.created_at)
    )
    return [TelegramContactOut(name=c.name, linked_at=c.created_at) for c in rows]


@router.delete("/devices/me/telegram/contacts", response_model=StatusOut)
def remove_contacts(dev: Device = Depends(current_device), s: Session = Depends(get_session)) -> StatusOut:
    s.execute(delete(TelegramContact).where(TelegramContact.device_id == dev.id))
    s.execute(delete(TelegramInvite).where(TelegramInvite.device_id == dev.id))
    s.commit()
    return StatusOut(status="removed")


@router.post("/telegram/webhook", include_in_schema=False)
def webhook(
    update: dict[str, Any] = Body(default_factory=dict),
    x_telegram_bot_api_secret_token: str | None = Header(default=None),
    bot: Bot = Depends(require_bot),
    s: Session = Depends(get_session),
) -> dict:
    if not x_telegram_bot_api_secret_token or not secrets.compare_digest(
        x_telegram_bot_api_secret_token, bot.secret
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Bad secret")
    msg = update.get("message")
    if not isinstance(msg, dict) or not isinstance(msg.get("chat"), dict):
        return {"ok": True}  # always 200, or Telegram keeps re-sending the update
    chat = msg["chat"]
    if chat.get("type") != "private" or not isinstance(chat.get("id"), int):
        return {"ok": True}
    chat_id: int = chat["id"]
    text = str(msg.get("text") or "").strip()
    name = str((msg.get("from") or {}).get("first_name") or "Contact")[:80]

    if text.startswith("/start"):
        send(bot, chat_id, _start(s, chat_id, name, text.removeprefix("/start").strip()))
    elif text.startswith("/stop"):
        n = s.execute(delete(TelegramContact).where(TelegramContact.chat_id == chat_id)).rowcount or 0
        s.commit()
        send(
            bot,
            chat_id,
            "Stopped. You will not get Sajag SOS alerts any more." if n else "You were not subscribed.",
        )
    else:
        send(bot, chat_id, "This bot only sends Sajag SOS alerts. Send /stop to unsubscribe.")
    return {"ok": True}


def _start(s: Session, chat_id: int, name: str, code: str) -> str:
    if not code:
        return "Hello! To get a driver's Sajag SOS alerts, open the invite link they shared with you."
    inv = s.get(TelegramInvite, code)
    if inv is None or _aware(inv.expires_at) < utcnow():
        return "This invite link has expired or is not valid. Ask the driver to send a new one."
    dev = s.get(Device, inv.device_id)
    if dev is None:
        return "This invite link is no longer valid."
    if s.get(TelegramContact, (dev.id, chat_id)) is None:
        count = s.scalar(select(func.count()).where(TelegramContact.device_id == dev.id)) or 0
        if count >= MAX_CONTACTS_PER_DEVICE:
            return f"{dev.display_name} already has {MAX_CONTACTS_PER_DEVICE} Telegram contacts."
        s.add(TelegramContact(device_id=dev.id, chat_id=chat_id, name=name))
        s.commit()
    return (
        f"Done. If Sajag detects that {dev.display_name} may be asleep or in danger at the wheel, "
        "you will get a message here with their location. Send /stop to stop."
    )


def _aware(dt: datetime) -> datetime:
    """SQLite returns naive datetimes; they are stored in UTC."""
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def notify_sos(
    s: Session,
    bot: Bot | None,
    dev: Device,
    risk: float,
    reasons: list[str],
    lat: float | None,
    lon: float | None,
) -> int:
    """Messages the driver's Telegram contacts. Returns how many got the alert. Never raises."""
    if bot is None:
        return 0
    try:
        chats = list(s.scalars(select(TelegramContact.chat_id).where(TelegramContact.device_id == dev.id)))
        if not chats:
            return 0
        hour_ago = utcnow() - timedelta(hours=1)
        recent = (
            s.scalar(select(func.count()).where(Sos.device_id == dev.id, Sos.created_at >= hour_ago)) or 0
        )
        if recent > MAX_SOS_ALERTS_PER_HOUR:
            log.warning("telegram sos rate limit for a device")
            return 0
        signs = ", ".join(REASON_TEXT.get(r, r) for r in reasons[:4])
        lines = [
            "\U0001f6a8 SAJAG SOS",
            f"{dev.display_name} may be drowsy or in danger at the wheel (risk {round(risk)}/100).",
        ]
        if signs:
            lines.append(f"Signs: {signs}.")
        lines.append("Please call them now.")
        if lat is not None and lon is not None:
            lines.append(f"Location: https://maps.google.com/?q={lat:.5f},{lon:.5f}")
        text = "\n".join(lines)
        sent = 0
        for chat_id in chats:
            if send(bot, chat_id, text):
                sent += 1
                if lat is not None and lon is not None:
                    send_location(bot, chat_id, lat, lon)
        return sent
    except Exception as exc:  # an SOS must never fail because of Telegram
        log.error("telegram sos failed: %s", type(exc).__name__)
        return 0
