"""Pydantic v2 request / response schemas (docs/SPECIFICATION.md §2).

Every model forbids unknown fields, so a payload that tries to smuggle media (frames, crops,
landmarks) is rejected with 422. Never add an image or landmark field here.
"""

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

EventType = Literal[
    "long_blink", "microsleep", "yawn", "head_nod", "look_away", "face_lost",
    "harsh_brake", "rapid_accel", "sharp_turn", "swerve", "speeding",
    "alert_raised", "alert_cleared", "im_ok", "rest_suggested", "sos",
]  # fmt: skip


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DeviceRegister(Strict):
    display_name: str = Field(min_length=1, max_length=60)
    language: Literal["hi", "kn", "en"] = "en"
    fleet_code: str | None = None


class DeviceRegistered(Strict):
    device_id: UUID
    device_key: str


class TripStart(Strict):
    trip_id: UUID
    started_at: datetime


class TripStarted(Strict):
    trip_id: UUID
    status: Literal["open", "closed"]


class RiskEventIn(Strict):
    id: UUID
    trip_id: UUID
    type: EventType
    started_at: datetime
    duration_ms: int = Field(ge=0, le=600_000)
    severity: float = Field(ge=0, le=1)
    peak_value: float | None = None
    risk_score: float = Field(ge=0, le=100)
    alert_level: int = Field(ge=0, le=4)
    speed_kmh: float | None = Field(default=None, ge=0, le=250)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)


class EventBatch(Strict):
    events: list[RiskEventIn] = Field(max_length=500)


class BatchResult(Strict):
    accepted: int
    duplicates: int


class TripSummaryIn(Strict):
    trip_id: UUID
    ended_at: datetime
    distance_km: float = Field(ge=0)
    duration_min: float = Field(ge=0)
    avg_risk: float = Field(ge=0, le=100)
    max_risk: float = Field(ge=0, le=100)
    counts: dict[EventType, int]
    safety_score: float = Field(ge=0, le=100)


class SosIn(Strict):
    id: UUID
    trip_id: UUID
    risk_score: float = Field(ge=0, le=100)
    reasons: list[EventType] = Field(max_length=20)
    lat: float | None = Field(default=None, ge=-90, le=90)  # full precision allowed for SOS only
    lon: float | None = Field(default=None, ge=-180, le=180)


class SosDelivered(Strict):
    status: Literal["delivered"]
    notified: int


class LinkIn(Strict):
    kind: Literal["family", "fleet"]
    invite_code: str = Field(min_length=4, max_length=64)


class StatusOut(Strict):
    status: str


class TelegramInviteOut(Strict):
    url: str
    bot: str
    expires_at: datetime


class TelegramContactOut(Strict):
    name: str
    linked_at: datetime


class DriverOverview(Strict):
    device_id: UUID
    display_name: str
    last_seen: datetime | None
    trips_7d: int
    avg_safety_7d: float | None
    open_sos: int


class TripOut(Strict):
    trip_id: UUID
    device_id: UUID
    started_at: datetime
    ended_at: datetime | None
    distance_km: float | None
    duration_min: float | None
    avg_risk: float | None
    max_risk: float | None
    safety_score: float | None
    counts: dict[str, int] | None


class TrendPoint(Strict):
    date: date
    avg_risk: float | None
    safety_score: float | None
    events: int


class SosOut(Strict):
    id: UUID
    device_id: UUID
    display_name: str
    trip_id: UUID
    risk_score: float
    reasons: list[str]
    lat: float | None
    lon: float | None
    created_at: datetime
    acked_at: datetime | None


class HotspotCell(Strict):
    lat: float
    lon: float
    harsh_events: int
    distinct_drivers: int


class Health(Strict):
    status: str
    db: str
    version: str
