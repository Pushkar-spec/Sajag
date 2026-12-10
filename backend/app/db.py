"""SQLAlchemy 2.x tables and session (docs/SPECIFICATION.md §5).

SQLite for the hackathon; the same models run on Postgres via DATABASE_URL. UUIDs are stored as
36-char text. The server never stores media: there is no column that could hold an image.
"""

from collections.abc import Iterator
from datetime import UTC, datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    create_engine,
    event,
)
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker


def utcnow() -> datetime:
    return datetime.now(UTC)


class Base(DeclarativeBase):
    pass


class Device(Base):
    __tablename__ = "devices"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    display_name: Mapped[str] = mapped_column(String(60))
    language: Mapped[str] = mapped_column(String(2))
    key_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_seen: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    __table_args__ = (CheckConstraint("language IN ('hi','kn','en')", name="ck_devices_language"),)


class Viewer(Base):
    """A fleet manager or family member who can read linked devices."""

    __tablename__ = "viewers"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    kind: Mapped[str] = mapped_column(String(6))
    name: Mapped[str] = mapped_column(String(80))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    invite_code: Mapped[str] = mapped_column(String(64), unique=True)
    __table_args__ = (CheckConstraint("kind IN ('fleet','family')", name="ck_viewers_kind"),)


class Link(Base):
    __tablename__ = "links"
    viewer_id: Mapped[str] = mapped_column(ForeignKey("viewers.id", ondelete="CASCADE"), primary_key=True)
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    __table_args__ = (Index("idx_links_device", "device_id"),)


class Trip(Base):
    __tablename__ = "trips"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    distance_km: Mapped[float | None] = mapped_column(Float)
    duration_min: Mapped[float | None] = mapped_column(Float)
    avg_risk: Mapped[float | None] = mapped_column(Float)
    max_risk: Mapped[float | None] = mapped_column(Float)
    safety_score: Mapped[float | None] = mapped_column(Float)
    counts_json: Mapped[str | None] = mapped_column(Text)
    __table_args__ = (
        CheckConstraint("safety_score BETWEEN 0 AND 100", name="ck_trips_safety"),
        Index("idx_trips_device_started", "device_id", "started_at"),
    )


class Event(Base):
    __tablename__ = "events"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)  # client UUID = idempotency key
    trip_id: Mapped[str] = mapped_column(ForeignKey("trips.id", ondelete="CASCADE"))
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"))
    type: Mapped[str] = mapped_column(String(20))
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    duration_ms: Mapped[int] = mapped_column(Integer)
    severity: Mapped[float] = mapped_column(Float)
    peak_value: Mapped[float | None] = mapped_column(Float)
    risk_score: Mapped[float] = mapped_column(Float)
    alert_level: Mapped[int] = mapped_column(Integer)
    speed_kmh: Mapped[float | None] = mapped_column(Float)
    lat: Mapped[float | None] = mapped_column(Float)
    lon: Mapped[float | None] = mapped_column(Float)
    cell: Mapped[str | None] = mapped_column(String(32))
    __table_args__ = (
        CheckConstraint("duration_ms >= 0", name="ck_events_duration"),
        CheckConstraint("severity BETWEEN 0 AND 1", name="ck_events_severity"),
        CheckConstraint("alert_level BETWEEN 0 AND 4", name="ck_events_level"),
        Index("idx_events_trip", "trip_id", "started_at"),
        Index("idx_events_cell_type", "cell", "type"),
    )


class Sos(Base):
    __tablename__ = "sos"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"))
    trip_id: Mapped[str] = mapped_column(ForeignKey("trips.id", ondelete="CASCADE"))
    risk_score: Mapped[float] = mapped_column(Float)
    reasons_json: Mapped[str] = mapped_column(Text)
    lat: Mapped[float | None] = mapped_column(Float)
    lon: Mapped[float | None] = mapped_column(Float)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    acked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    acked_by: Mapped[str | None] = mapped_column(ForeignKey("viewers.id", ondelete="SET NULL"))
    __table_args__ = (Index("idx_sos_device_open", "device_id", "acked_at"),)


class TelegramInvite(Base):
    """A code the driver shares (t.me/<bot>?start=<code>) so a contact can opt in to their SOS alerts."""

    __tablename__ = "telegram_invites"
    code: Mapped[str] = mapped_column(String(32), primary_key=True)
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class TelegramContact(Base):
    """A Telegram chat that opted in to a driver's SOS alerts (by pressing Start on an invite)."""

    __tablename__ = "telegram_contacts"
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"), primary_key=True)
    chat_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    __table_args__ = (Index("idx_telegram_contacts_chat", "chat_id"),)


class DriverProfile(Base):
    """The per-driver profile the phone learned (numbers only), as last uploaded."""

    __tablename__ = "driver_profiles"
    device_id: Mapped[str] = mapped_column(ForeignKey("devices.id", ondelete="CASCADE"), primary_key=True)
    profile_json: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Database:
    def __init__(self, url: str):
        connect_args = {"check_same_thread": False} if url.startswith("sqlite") else {}
        # pool_pre_ping: serverless instances resume with stale connections.
        self.engine: Engine = create_engine(url, connect_args=connect_args, pool_pre_ping=True)
        if url.startswith("sqlite"):
            event.listen(self.engine, "connect", _sqlite_pragmas)
        self.SessionLocal = sessionmaker(self.engine, expire_on_commit=False)

    def create_all(self) -> None:
        Base.metadata.create_all(self.engine)

    def session(self) -> Iterator[Session]:
        with self.SessionLocal() as s:
            yield s


def _sqlite_pragmas(dbapi_conn, _record) -> None:
    cur = dbapi_conn.cursor()
    cur.execute("PRAGMA foreign_keys=ON")
    cur.execute("PRAGMA journal_mode=WAL")
    cur.close()
