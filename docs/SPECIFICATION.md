# Sajag: Data Models & API Specification

## 1. On-Device Data Models (`app/src/types.ts`)

All on-device types are TypeScript with `strict: true`. Time `t` is milliseconds on the session clock (`performance.now()` live, video time in replay).

```typescript
// ---------- Raw samples (SignalSource → SampleBus) ----------
export type FrameSample = { kind: 'frame'; t: number; frame: VideoFrame | HTMLVideoElement };
export type MotionSample = {
  kind: 'motion'; t: number;
  acc: [number, number, number];      // m/s², without gravity (phone frame)
  accG: [number, number, number];     // m/s², including gravity (phone frame)
  gyro: [number, number, number];     // deg/s (alpha, beta, gamma rates)
};
export type GeoSample = {
  kind: 'geo'; t: number;
  lat: number; lon: number;
  speedKmh: number | null; accuracyM: number; heading: number | null;
};
export type Sample = FrameSample | MotionSample | GeoSample;

// ---------- Calibration (10 s, car still, driver looking ahead) ----------
export interface CalibrationProfile {
  createdAt: string;                  // ISO time
  earOpen: number;                    // median EAR with eyes open
  earClosedThreshold: number;         // e.g. max(0.18, 0.75 * earOpen)
  marClosed: number;                  // median MAR, mouth closed
  neutralYawDeg: number;
  neutralPitchDeg: number;
  gravityPhone: [number, number, number]; // unit "up" vector in phone frame
  forwardPhone: [number, number, number] | null; // learned on first acceleration
  quality: 'good' | 'low_light' | 'no_face' | 'moving';
}

// ---------- Per-frame face features ----------
export interface FaceFeatures {
  t: number;
  faceFound: boolean;
  ear: number;                        // mean of both eyes
  mar: number;
  yawDeg: number; pitchDeg: number; rollDeg: number;
  pEyesClosed: number | null;         // MobileNetV2, null if model off
  pYawn: number | null;
}

// ---------- Events (the only thing that is ever synced) ----------
export type EventType =
  | 'long_blink' | 'microsleep' | 'yawn' | 'head_nod' | 'look_away' | 'face_lost'
  | 'harsh_brake' | 'rapid_accel' | 'sharp_turn' | 'swerve' | 'speeding'
  | 'alert_raised' | 'alert_cleared' | 'im_ok' | 'rest_suggested' | 'sos'
  // added 7 Dec (REQUIREMENTS_ALIGNMENT.md); synced in their own batches for older APIs
  | 'rash_driving' | 'phone_use' | 'lane_weave' | 'break_reminder';

export interface RiskEvent {
  id: string;                         // UUIDv4, generated on device (idempotency key)
  tripId: string;
  type: EventType;
  startedAt: string;                  // ISO time
  durationMs: number;
  severity: number;                   // 0–1, detector-specific
  peakValue: number | null;           // e.g. -0.52 (g) or 1800 (ms eye closure)
  riskScore: number;                  // Driver Risk Score at event time
  alertLevel: 0 | 1 | 2 | 3 | 4;
  speedKmh: number | null;
  lat: number | null;                 // rounded to 3 decimals (~100 m)
  lon: number | null;
}

export interface RiskState {
  t: number;
  fatigue: number;                    // 0–100
  driving: number;                    // 0–100
  risk: number;                       // 0–100
  level: 0 | 1 | 2 | 3 | 4;
  reasons: EventType[];               // shown on screen, e.g. ["long_blink","swerve"]
  mode: 'full' | 'basic';             // 'basic' = rules only, a model failed to load
}

export interface TripSummary {
  tripId: string;
  startedAt: string; endedAt: string;
  distanceKm: number; durationMin: number;
  avgRisk: number; maxRisk: number;
  counts: Partial<Record<EventType, number>>;
  safetyScore: number;                // 100 − weighted penalties, see SCORING_AND_ALERTS.md
}
```

---

## 2. Backend Data Models (`backend/app/models.py`)

Pydantic v2 mirrors of the on-device types. The server **rejects** any payload field that looks like media (`extra='forbid'`).

```python
from datetime import datetime
from typing import Literal, Optional
from uuid import UUID
from pydantic import BaseModel, Field, ConfigDict

EventType = Literal[
    'long_blink', 'microsleep', 'yawn', 'head_nod', 'look_away', 'face_lost',
    'harsh_brake', 'rapid_accel', 'sharp_turn', 'swerve', 'speeding',
    'alert_raised', 'alert_cleared', 'im_ok', 'rest_suggested', 'sos',
    'rash_driving', 'phone_use', 'lane_weave', 'break_reminder',
]

class Strict(BaseModel):
    model_config = ConfigDict(extra='forbid')

class DeviceRegister(Strict):
    display_name: str = Field(max_length=60)
    language: Literal['hi', 'kn', 'en'] = 'en'
    fleet_code: Optional[str] = None          # joins a fleet if provided

class DeviceRegistered(Strict):
    device_id: UUID
    device_key: str                            # shown once, stored on phone

class TripStart(Strict):
    trip_id: UUID
    started_at: datetime

class RiskEventIn(Strict):
    id: UUID
    trip_id: UUID
    type: EventType
    started_at: datetime
    duration_ms: int = Field(ge=0, le=600_000)
    severity: float = Field(ge=0, le=1)
    peak_value: Optional[float] = None
    risk_score: float = Field(ge=0, le=100)
    alert_level: int = Field(ge=0, le=4)
    speed_kmh: Optional[float] = Field(default=None, ge=0, le=250)
    lat: Optional[float] = Field(default=None, ge=-90, le=90)
    lon: Optional[float] = Field(default=None, ge=-180, le=180)

class EventBatch(Strict):
    events: list[RiskEventIn] = Field(max_length=500)

class BatchResult(Strict):
    accepted: int
    duplicates: int

class TripSummaryIn(Strict):
    trip_id: UUID
    ended_at: datetime
    distance_km: float
    duration_min: float
    avg_risk: float
    max_risk: float
    counts: dict[EventType, int]
    safety_score: float = Field(ge=0, le=100)

class SosIn(Strict):
    id: UUID                                   # idempotency key
    trip_id: UUID
    risk_score: float
    reasons: list[EventType]
    lat: Optional[float] = None                # full precision allowed for SOS only
    lon: Optional[float] = None

class DriverOverview(Strict):
    device_id: UUID
    display_name: str
    last_seen: Optional[datetime]
    trips_7d: int
    avg_safety_7d: Optional[float]
    open_sos: int

class HotspotCell(Strict):
    lat: float
    lon: float                                 # cell centre
    harsh_events: int
    distinct_drivers: int                      # always ≥ 3 in responses
```

---

## 3. REST API Contract (`/api/v1`)

Auth: phones send `X-Device-Key`. Dashboard viewers (fleet manager or family member) send `Authorization: Bearer <viewer_token>`. Every read is scoped to the viewer's linked devices.

### Phone endpoints
- **`POST /api/v1/devices/register`**: Body `DeviceRegister` → `DeviceRegistered`.
- **`POST /api/v1/trips`**: Body `TripStart` → `{"trip_id": "...", "status": "open"}`. Idempotent on `trip_id`.
- **`POST /api/v1/events:batch`**: Body `EventBatch` → `BatchResult`. Idempotent on event `id`.
- **`POST /api/v1/trips/{trip_id}/summary`**: Body `TripSummaryIn` → `{"status": "closed"}`.
- **`POST /api/v1/sos`**: Body `SosIn` → `{"status": "delivered", "notified": 2}`. Idempotent on `id`.
- **`POST /api/v1/devices/me/links`**: Body `{"kind": "family" | "fleet", "invite_code": "..."}`. Opt-in link.
- **`PUT /api/v1/devices/me/profile`**: Body `DriverProfileIn` (numbers only: learned baselines, risky hours, 24-hour fatigue and driving histograms, habit rates) → `{"status": "saved"}`. Replaces the last upload. Best effort from the phone.
- **`DELETE /api/v1/devices/me`**: Deletes the device and all its data, including the learned profile (right to erase).

### Dashboard endpoints
- **`GET /api/v1/drivers`** → `list[DriverOverview]`
- **`GET /api/v1/drivers/{device_id}/trips?limit=20&before=<iso>`** → trips with summaries (keyset pagination)
- **`GET /api/v1/trips/{trip_id}/events`** → `list[RiskEventIn]` for the trip timeline
- **`GET /api/v1/drivers/{device_id}/trend?days=30`** → daily `{date, avg_risk, safety_score, events}`
- **`GET /api/v1/drivers/{device_id}/profile?days=30`** → `DriverProfileOut`: habits per 100 km and per hour, tiredness signs and driving minutes by hour of day (India time), risky hours, safety trend (last 5 vs previous 5 trips), top risks, coaching lines and the phone's learned profile
- **`GET /api/v1/sos/open`** → open SOS alerts; **`POST /api/v1/sos/{id}/ack`** acknowledges one
- **`GET /api/v1/sos/stream`** → `text/event-stream` of new SOS alerts (polling every 10 s is the fallback)
- **`GET /api/v1/hotspots?bbox=minLon,minLat,maxLon,maxLat`** → `list[HotspotCell]`

### Health
- **`GET /healthz`** → `{"status": "ok", "db": "ok", "version": "..."}`

---

## 4. Event Stream (SSE) for the Dashboard

```json
event: sos
data: {
  "id": "4a1f...",
  "device_id": "b72c...",
  "display_name": "Ravi",
  "risk_score": 91,
  "reasons": ["microsleep", "swerve"],
  "lat": 12.97194, "lon": 77.59369,
  "created_at": "2026-12-08T22:41:07+05:30"
}

event: trip_closed
data: {"trip_id": "9d0e...", "device_id": "b72c...", "safety_score": 74}
```

---

## 5. Database Schema (`backend/app/db.py`)

SQLite for the hackathon, same DDL on Postgres (swap `TEXT` UUIDs for `UUID`).

```sql
CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    language TEXT NOT NULL CHECK (language IN ('hi','kn','en')),
    key_hash TEXT NOT NULL,                       -- bcrypt of device_key
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_seen TIMESTAMP
);

CREATE TABLE viewers (                            -- fleet managers and family members
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('fleet','family')),
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    invite_code TEXT UNIQUE NOT NULL
);

CREATE TABLE links (
    viewer_id TEXT NOT NULL REFERENCES viewers(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (viewer_id, device_id)
);
CREATE INDEX idx_links_device ON links(device_id);

CREATE TABLE trips (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    started_at TIMESTAMP NOT NULL,
    ended_at TIMESTAMP,
    distance_km REAL, duration_min REAL,
    avg_risk REAL, max_risk REAL,
    safety_score REAL CHECK (safety_score BETWEEN 0 AND 100),
    counts_json TEXT
);
CREATE INDEX idx_trips_device_started ON trips(device_id, started_at DESC);

CREATE TABLE events (
    id TEXT PRIMARY KEY,                          -- client UUID = idempotency key
    trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    started_at TIMESTAMP NOT NULL,
    duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
    severity REAL NOT NULL CHECK (severity BETWEEN 0 AND 1),
    peak_value REAL,
    risk_score REAL NOT NULL,
    alert_level INTEGER NOT NULL CHECK (alert_level BETWEEN 0 AND 4),
    speed_kmh REAL,
    lat REAL, lon REAL,                           -- already rounded on device
    cell TEXT                                     -- hotspot grid key, set on insert
);
CREATE INDEX idx_events_trip ON events(trip_id, started_at);
CREATE INDEX idx_events_cell_type ON events(cell, type);

CREATE TABLE sos (
    id TEXT PRIMARY KEY,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    risk_score REAL NOT NULL,
    reasons_json TEXT NOT NULL,
    lat REAL, lon REAL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    acked_at TIMESTAMP,
    acked_by TEXT REFERENCES viewers(id)
);
CREATE INDEX idx_sos_open ON sos(device_id) WHERE acked_at IS NULL;
```

Hotspot query: group `events` where `type IN ('harsh_brake','swerve','sharp_turn')` by `cell`, `HAVING COUNT(DISTINCT device_id) >= 3`.

---

## 6. On-Device Storage (IndexedDB, `app/src/sync/db.ts`)

| Store | Key | Contents | Leaves the phone? |
| :--- | :--- | :--- | :--- |
| `profile` | `'me'` | `CalibrationProfile`, language, emergency contact | No |
| `trips` | `tripId` | `TripSummary` | Yes (summary only) |
| `events` | `id` | `RiskEvent` + `sent: boolean` | Yes |
| `osm_cache` | grid key | `{maxspeedKmh, roadClass, fetchedAt}` | No |
| `sessions` | `sessionId` | Opt-in replay recordings (video Blob + JSONL) | **Never** |

---

## 7. Replay Session Format (`replays/<session>/`)

```text
replays/2026-12-09_passenger_highway/
├── meta.json        # device model, mount, lighting, scenario labels, consent: true
├── face.webm        # front camera, MediaRecorder, 640x480 @ 15–30 fps
└── sensors.jsonl    # one Sample per line, same clock as the video
```

```json
{"kind":"motion","t":10433.2,"acc":[0.12,-0.03,0.41],"accG":[0.15,9.71,0.52],"gyro":[0.4,-1.2,0.1]}
{"kind":"geo","t":10500.0,"lat":12.97191,"lon":77.59366,"speedKmh":42.5,"accuracyM":6,"heading":81}
```

`meta.json` may also carry `labels`: hand-marked ground truth (`[{"type":"long_blink","start":31200,"end":33100}]`) used by `scripts/evaluate_replay.py`.
