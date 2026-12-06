"""Endpoints called by the driver's phone (X-Device-Key). Only scores and events arrive here,
never video or images: the schemas forbid unknown fields."""

import json
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..auth import current_device, get_session, hash_secret, new_secret
from ..db import Device, DriverProfile, Event, Link, Sos, Trip, Viewer, utcnow
from ..models import (
    BatchResult,
    DeviceRegister,
    DeviceRegistered,
    DriverProfileIn,
    EventBatch,
    LinkIn,
    SosDelivered,
    SosIn,
    StatusOut,
    TripStart,
    TripStarted,
    TripSummaryIn,
)
from ..services.geo import cell_key, round_coord
from ..services.insert import insert_ignore
from .telegram import notify_sos

router = APIRouter(prefix="/api/v1", tags=["phone"])


@router.post("/devices/register", response_model=DeviceRegistered, status_code=201)
def register(body: DeviceRegister, s: Session = Depends(get_session)) -> DeviceRegistered:
    key = new_secret()
    dev = Device(
        id=str(uuid4()), display_name=body.display_name, language=body.language, key_hash=hash_secret(key)
    )
    s.add(dev)
    if body.fleet_code:
        viewer = s.scalar(select(Viewer).where(Viewer.invite_code == body.fleet_code, Viewer.kind == "fleet"))
        if viewer is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown fleet code")
        s.flush()
        s.add(Link(viewer_id=viewer.id, device_id=dev.id))
    s.commit()
    return DeviceRegistered(device_id=UUID(dev.id), device_key=key)


@router.post("/devices/me/links", response_model=StatusOut)
def link(body: LinkIn, dev: Device = Depends(current_device), s: Session = Depends(get_session)) -> StatusOut:
    viewer = s.scalar(select(Viewer).where(Viewer.invite_code == body.invite_code, Viewer.kind == body.kind))
    if viewer is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown invite code")
    if s.get(Link, (viewer.id, dev.id)) is None:
        s.add(Link(viewer_id=viewer.id, device_id=dev.id))
        s.commit()
    return StatusOut(status="linked")


@router.delete("/devices/me/links/{invite_code}", response_model=StatusOut)
def unlink(
    invite_code: str, dev: Device = Depends(current_device), s: Session = Depends(get_session)
) -> StatusOut:
    viewer = s.scalar(select(Viewer).where(Viewer.invite_code == invite_code))
    if viewer is not None and (ln := s.get(Link, (viewer.id, dev.id))) is not None:
        s.delete(ln)
        s.commit()
    return StatusOut(status="unlinked")


@router.delete("/devices/me", response_model=StatusOut)
def erase(dev: Device = Depends(current_device), s: Session = Depends(get_session)) -> StatusOut:
    """Right to erase: deletes the device and, by cascade, all of its trips, events and SOS."""
    s.delete(dev)
    s.commit()
    return StatusOut(status="deleted")


@router.put("/devices/me/profile", response_model=StatusOut)
def put_profile(
    body: DriverProfileIn, dev: Device = Depends(current_device), s: Session = Depends(get_session)
) -> StatusOut:
    """Stores what the phone learned about its driver (numbers only; replaces the last upload)."""
    row = s.get(DriverProfile, dev.id)
    if row is None:
        row = DriverProfile(device_id=dev.id, profile_json="{}")
        s.add(row)
    row.profile_json = body.model_dump_json()
    row.updated_at = utcnow()
    s.commit()
    return StatusOut(status="saved")


def _own_trip(s: Session, dev: Device, trip_id: UUID, create_at=None) -> Trip:
    trip = s.get(Trip, str(trip_id))
    if trip is None:
        if create_at is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown trip")
        trip = Trip(id=str(trip_id), device_id=dev.id, started_at=create_at)
        s.add(trip)
        s.flush()
    elif trip.device_id != dev.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown trip")
    return trip


@router.post("/trips", response_model=TripStarted)
def start_trip(
    body: TripStart, dev: Device = Depends(current_device), s: Session = Depends(get_session)
) -> TripStarted:
    trip = _own_trip(s, dev, body.trip_id, create_at=body.started_at)
    s.commit()
    return TripStarted(trip_id=body.trip_id, status="closed" if trip.ended_at else "open")


@router.post("/events:batch", response_model=BatchResult)
def events_batch(
    body: EventBatch, dev: Device = Depends(current_device), s: Session = Depends(get_session)
) -> BatchResult:
    rows = []
    for e in body.events:
        # Offline phones may send events before the trip-start call arrives: open the trip implicitly.
        _own_trip(s, dev, e.trip_id, create_at=e.started_at)
        lat, lon = round_coord(e.lat), round_coord(e.lon)  # enforce ~100 m even if the phone did not
        rows.append(
            {
                "id": str(e.id),
                "trip_id": str(e.trip_id),
                "device_id": dev.id,
                "type": e.type,
                "started_at": e.started_at,
                "duration_ms": e.duration_ms,
                "severity": e.severity,
                "peak_value": e.peak_value,
                "risk_score": e.risk_score,
                "alert_level": e.alert_level,
                "speed_kmh": e.speed_kmh,
                "lat": lat,
                "lon": lon,
                "cell": cell_key(lat, lon),
            }
        )
    accepted = insert_ignore(s, Event.__table__, rows)
    s.commit()
    return BatchResult(accepted=accepted, duplicates=len(rows) - accepted)


@router.post("/trips/{trip_id}/summary", response_model=StatusOut)
def close_trip(
    trip_id: UUID,
    body: TripSummaryIn,
    dev: Device = Depends(current_device),
    s: Session = Depends(get_session),
) -> StatusOut:
    if body.trip_id != trip_id:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "trip_id mismatch")
    trip = _own_trip(s, dev, trip_id)
    trip.ended_at = body.ended_at
    trip.distance_km = body.distance_km
    trip.duration_min = body.duration_min
    trip.avg_risk = body.avg_risk
    trip.max_risk = body.max_risk
    trip.safety_score = body.safety_score
    trip.counts_json = json.dumps(body.counts)
    s.commit()
    return StatusOut(status="closed")


@router.post("/sos", response_model=SosDelivered)
def sos(
    body: SosIn, request: Request, dev: Device = Depends(current_device), s: Session = Depends(get_session)
) -> SosDelivered:
    _own_trip(s, dev, body.trip_id, create_at=utcnow())
    is_new = insert_ignore(
        s,
        Sos.__table__,
        [
            {
                "id": str(body.id),
                "device_id": dev.id,
                "trip_id": str(body.trip_id),
                "risk_score": body.risk_score,
                "reasons_json": json.dumps(body.reasons),
                "lat": body.lat,
                "lon": body.lon,
                "created_at": utcnow(),
            }
        ],
    )
    notified = len(list(s.scalars(select(Link.viewer_id).where(Link.device_id == dev.id))))
    s.commit()
    if is_new:  # a re-sent SOS (offline retry) must not message the contacts twice
        bot = request.app.state.telegram
        notified += notify_sos(s, bot, dev, body.risk_score, list(body.reasons), body.lat, body.lon)
    return SosDelivered(status="delivered", notified=notified)
