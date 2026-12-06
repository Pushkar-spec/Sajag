"""Endpoints for fleet managers and family members (Bearer viewer token). Every read is
scoped to devices linked to the viewer via the `visible_device_ids` dependency."""

import json
from collections import defaultdict
from datetime import datetime, timedelta
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..auth import current_viewer, get_session, require_visible, visible_device_ids
from ..db import Device, DriverProfile, Event, Sos, Trip, Viewer, utcnow
from ..models import (
    DriverOverview,
    DriverProfileIn,
    DriverProfileOut,
    HotspotCell,
    RiskEventIn,
    SosOut,
    StatusOut,
    TrendPoint,
    TripOut,
)
from ..services.geo import HOTSPOT_TYPES, MIN_DISTINCT_DRIVERS, cell_centre
from ..services.profile import TripRow, build_profile

router = APIRouter(prefix="/api/v1", tags=["dashboard"])


def _trip_out(t: Trip) -> TripOut:
    return TripOut(
        trip_id=UUID(t.id),
        device_id=UUID(t.device_id),
        started_at=t.started_at,
        ended_at=t.ended_at,
        distance_km=t.distance_km,
        duration_min=t.duration_min,
        avg_risk=t.avg_risk,
        max_risk=t.max_risk,
        safety_score=t.safety_score,
        counts=json.loads(t.counts_json) if t.counts_json else None,
    )


@router.get("/drivers", response_model=list[DriverOverview])
def drivers(visible: set[str] = Depends(visible_device_ids), s: Session = Depends(get_session)):
    if not visible:
        return []
    since = utcnow() - timedelta(days=7)
    devices = s.scalars(select(Device).where(Device.id.in_(visible)).order_by(Device.display_name)).all()
    out = []
    for d in devices:
        trips_7d, avg_safety = s.execute(
            select(func.count(Trip.id), func.avg(Trip.safety_score)).where(
                Trip.device_id == d.id, Trip.started_at >= since
            )
        ).one()
        open_sos = s.scalar(select(func.count(Sos.id)).where(Sos.device_id == d.id, Sos.acked_at.is_(None)))
        out.append(
            DriverOverview(
                device_id=UUID(d.id),
                display_name=d.display_name,
                last_seen=d.last_seen,
                trips_7d=trips_7d,
                avg_safety_7d=round(avg_safety, 1) if avg_safety is not None else None,
                open_sos=open_sos or 0,
            )
        )
    return out


@router.get("/drivers/{device_id}/trips", response_model=list[TripOut])
def driver_trips(
    device_id: UUID,
    limit: int = Query(20, ge=1, le=100),
    before: datetime | None = None,
    visible: set[str] = Depends(visible_device_ids),
    s: Session = Depends(get_session),
):
    require_visible(str(device_id), visible)
    q = select(Trip).where(Trip.device_id == str(device_id))
    if before is not None:
        q = q.where(Trip.started_at < before)  # keyset pagination
    return [_trip_out(t) for t in s.scalars(q.order_by(Trip.started_at.desc()).limit(limit))]


@router.get("/trips/{trip_id}/events", response_model=list[RiskEventIn])
def trip_events(
    trip_id: UUID, visible: set[str] = Depends(visible_device_ids), s: Session = Depends(get_session)
):
    trip = s.get(Trip, str(trip_id))
    if trip is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    require_visible(trip.device_id, visible)
    rows = s.scalars(select(Event).where(Event.trip_id == trip.id).order_by(Event.started_at).limit(5000))
    return [
        RiskEventIn(
            id=UUID(e.id),
            trip_id=UUID(e.trip_id),
            type=e.type,
            started_at=e.started_at,
            duration_ms=e.duration_ms,
            severity=e.severity,
            peak_value=e.peak_value,
            risk_score=e.risk_score,
            alert_level=e.alert_level,
            speed_kmh=e.speed_kmh,
            lat=e.lat,
            lon=e.lon,
        )
        for e in rows
    ]


@router.get("/drivers/{device_id}/trend", response_model=list[TrendPoint])
def trend(
    device_id: UUID,
    days: int = Query(30, ge=1, le=365),
    visible: set[str] = Depends(visible_device_ids),
    s: Session = Depends(get_session),
):
    require_visible(str(device_id), visible)
    since = utcnow() - timedelta(days=days)
    trips = s.scalars(select(Trip).where(Trip.device_id == str(device_id), Trip.started_at >= since)).all()
    by_day: dict = defaultdict(lambda: {"risk": [], "safety": [], "events": 0})
    for t in trips:
        d = by_day[t.started_at.date()]
        if t.avg_risk is not None:
            d["risk"].append(t.avg_risk)
        if t.safety_score is not None:
            d["safety"].append(t.safety_score)
    ev_rows = s.execute(
        select(Event.started_at).where(
            Event.device_id == str(device_id), Event.started_at >= since, Event.type.not_in(_ALERT_TYPES)
        )
    )
    for (ts,) in ev_rows:
        by_day[ts.date()]["events"] += 1

    def avg(xs):
        return round(sum(xs) / len(xs), 1) if xs else None

    return [
        TrendPoint(date=day, avg_risk=avg(v["risk"]), safety_score=avg(v["safety"]), events=v["events"])
        for day, v in sorted(by_day.items())
    ]


_ALERT_TYPES = ("alert_raised", "alert_cleared", "im_ok", "rest_suggested", "sos", "break_reminder")


@router.get("/drivers/{device_id}/profile", response_model=DriverProfileOut)
def driver_profile(
    device_id: UUID,
    days: int = Query(30, ge=7, le=365),
    visible: set[str] = Depends(visible_device_ids),
    s: Session = Depends(get_session),
):
    """Habits, risky hours, safety trend and coaching from the last `days` days of synced data,
    plus the profile the driver's phone learned (if it uploaded one)."""
    require_visible(str(device_id), visible)
    dev = s.get(Device, str(device_id))
    if dev is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    since = utcnow() - timedelta(days=days)
    trips = [
        TripRow(t.started_at, t.duration_min, t.distance_km, t.safety_score)
        for t in s.scalars(select(Trip).where(Trip.device_id == dev.id, Trip.started_at >= since).limit(2000))
    ]
    events = s.execute(
        select(Event.type, Event.started_at)
        .where(Event.device_id == dev.id, Event.started_at >= since)
        .limit(50_000)
    ).all()
    row = s.get(DriverProfile, dev.id)
    learned = None
    if row is not None:
        try:
            learned = DriverProfileIn.model_validate_json(row.profile_json)
        except ValueError:  # an unreadable old upload is ignored, not a 500
            learned = None
    return DriverProfileOut(
        device_id=UUID(dev.id),
        display_name=dev.display_name,
        days=days,
        learned=learned,
        learned_received_at=row.updated_at if learned is not None else None,
        **build_profile(trips, [(t, ts) for t, ts in events]),
    )


def _sos_out(row: Sos, name: str) -> SosOut:
    return SosOut(
        id=UUID(row.id),
        device_id=UUID(row.device_id),
        display_name=name,
        trip_id=UUID(row.trip_id),
        risk_score=row.risk_score,
        reasons=json.loads(row.reasons_json),
        lat=row.lat,
        lon=row.lon,
        created_at=row.created_at,
        acked_at=row.acked_at,
    )


@router.get("/sos/open", response_model=list[SosOut])
def open_sos(visible: set[str] = Depends(visible_device_ids), s: Session = Depends(get_session)):
    if not visible:
        return []
    rows = s.execute(
        select(Sos, Device.display_name)
        .join(Device, Device.id == Sos.device_id)
        .where(Sos.device_id.in_(visible), Sos.acked_at.is_(None))
        .order_by(Sos.created_at.desc())
    ).all()
    return [_sos_out(r, name) for r, name in rows]


@router.post("/sos/{sos_id}/ack", response_model=StatusOut)
def ack_sos(
    sos_id: UUID,
    viewer: Viewer = Depends(current_viewer),
    visible: set[str] = Depends(visible_device_ids),
    s: Session = Depends(get_session),
):
    row = s.get(Sos, str(sos_id))
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    require_visible(row.device_id, visible)
    if row.acked_at is None:
        row.acked_at = utcnow()
        row.acked_by = viewer.id
        s.commit()
    return StatusOut(status="acknowledged")


@router.get("/hotspots", response_model=list[HotspotCell])
def hotspots(
    bbox: str = Query(..., description="minLon,minLat,maxLon,maxLat"),
    _viewer: Viewer = Depends(current_viewer),
    s: Session = Depends(get_session),
):
    try:
        min_lon, min_lat, max_lon, max_lat = (float(x) for x in bbox.split(","))
    except ValueError as err:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "bbox must be minLon,minLat,maxLon,maxLat"
        ) from err
    rows = s.execute(
        select(Event.cell, func.count(Event.id), func.count(func.distinct(Event.device_id)))
        .where(
            Event.type.in_(HOTSPOT_TYPES),
            Event.cell.is_not(None),
            Event.lat.between(min_lat, max_lat),
            Event.lon.between(min_lon, max_lon),
        )
        .group_by(Event.cell)
        .having(func.count(func.distinct(Event.device_id)) >= MIN_DISTINCT_DRIVERS)
        .limit(2000)
    ).all()
    out = []
    for cell, n, drivers_n in rows:
        lat, lon = cell_centre(cell)
        out.append(HotspotCell(lat=lat, lon=lon, harsh_events=n, distinct_drivers=drivers_n))
    return out
