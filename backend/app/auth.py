"""Device keys, viewer tokens and owner scoping.

Device keys and viewer tokens are random 256-bit secrets shown once; only their SHA-256 is
stored (high-entropy tokens do not need a slow hash). Every viewer read is scoped through
`visible_device_ids` in the dependency layer, never in individual routes.
"""

import hashlib
import secrets

from fastapi import Depends, Header, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import Device, Link, Viewer, utcnow


def new_secret() -> str:
    return secrets.token_urlsafe(32)


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def get_session(request: Request):
    yield from request.app.state.db.session()


def current_device(
    x_device_key: str | None = Header(default=None),
    s: Session = Depends(get_session),
) -> Device:
    if not x_device_key:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing X-Device-Key")
    dev = s.scalar(select(Device).where(Device.key_hash == hash_secret(x_device_key)))
    if dev is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Unknown device key")
    dev.last_seen = utcnow()
    s.commit()
    return dev


def current_viewer(
    authorization: str | None = Header(default=None),
    s: Session = Depends(get_session),
) -> Viewer:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing bearer token")
    token = authorization.split(" ", 1)[1].strip()
    viewer = s.scalar(select(Viewer).where(Viewer.token_hash == hash_secret(token)))
    if viewer is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Unknown viewer token")
    return viewer


def visible_device_ids(
    viewer: Viewer = Depends(current_viewer),
    s: Session = Depends(get_session),
) -> set[str]:
    return set(s.scalars(select(Link.device_id).where(Link.viewer_id == viewer.id)))


def require_visible(device_id: str, visible: set[str]) -> None:
    # 404, not 403: do not reveal that a device we cannot see exists.
    if device_id not in visible:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
