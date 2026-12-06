/**
 * Typed client for the Sajag dashboard endpoints (docs/SPECIFICATION.md §3). The viewer token
 * is a bearer secret; the server scopes every read to this viewer's linked drivers.
 */
export interface DriverOverview {
  device_id: string;
  display_name: string;
  last_seen: string | null;
  trips_7d: number;
  avg_safety_7d: number | null;
  open_sos: number;
}
export interface Trip {
  trip_id: string;
  device_id: string;
  started_at: string;
  ended_at: string | null;
  distance_km: number | null;
  duration_min: number | null;
  avg_risk: number | null;
  max_risk: number | null;
  safety_score: number | null;
  counts: Record<string, number> | null;
}
export interface RiskEvent {
  id: string;
  trip_id: string;
  type: string;
  started_at: string;
  duration_ms: number;
  severity: number;
  peak_value: number | null;
  risk_score: number;
  alert_level: number;
  speed_kmh: number | null;
  lat: number | null;
  lon: number | null;
}
export interface TrendPoint {
  date: string;
  avg_risk: number | null;
  safety_score: number | null;
  events: number;
}
export interface Sos {
  id: string;
  device_id: string;
  display_name: string;
  trip_id: string;
  risk_score: number;
  reasons: string[];
  lat: number | null;
  lon: number | null;
  created_at: string;
  acked_at: string | null;
}
export interface HotspotCell {
  lat: number;
  lon: number;
  harsh_events: number;
  distinct_drivers: number;
}

export type HabitKey = 'harsh' | 'rash' | 'speeding' | 'distraction' | 'fatigue';
export interface Habit {
  key: HabitKey;
  count: number;
  per_100km: number | null;
  per_hour: number | null;
}
/** What the driver's phone learned (numbers only), as last uploaded. */
export interface LearnedProfile {
  trips: number;
  driving_hours: number;
  updated_at: string;
  ear_open: number | null;
  ear_closed_threshold: number | null;
  mar_closed: number | null;
  perclos_normal: number | null;
  tiring_onset_min: number | null;
  risky_hours: number[];
  fatigue_by_hour: number[];
  driving_min_by_hour: number[];
  harsh_per_hour: number | null;
  speeding_min_per_hour: number | null;
  distraction_per_hour: number | null;
  fatigue_per_hour: number | null;
  safety_avg: number | null;
}
export interface DriverProfile {
  device_id: string;
  display_name: string;
  days: number;
  trips: number;
  distance_km: number;
  driving_hours: number;
  habits: Habit[];
  top_risks: string[];
  /** Fatigue signs and driving minutes per hour of day (India time), index 0–23. */
  fatigue_by_hour: number[];
  driving_min_by_hour: number[];
  risky_hours: number[];
  safety_recent: number | null;
  safety_previous: number | null;
  trend: 'improving' | 'worsening' | 'steady' | 'not_enough_data';
  coaching: string[];
  learned: LearnedProfile | null;
  learned_received_at: string | null;
}

export class Api {
  constructor(
    readonly baseUrl: string,
    private readonly token: string,
    private readonly fetcher: typeof fetch = (...a) => fetch(...a),
  ) {}

  private async get<T>(path: string, method = 'GET'): Promise<T> {
    const res = await this.fetcher(`${this.baseUrl.replace(/\/$/, '')}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (res.status === 401) throw new Error('Invalid viewer token');
    if (!res.ok) throw new Error(`${method} ${path} failed (HTTP ${res.status})`);
    return (await res.json()) as T;
  }

  drivers = () => this.get<DriverOverview[]>('/api/v1/drivers');
  trips = (deviceId: string, limit = 20) =>
    this.get<Trip[]>(`/api/v1/drivers/${deviceId}/trips?limit=${limit}`);
  tripEvents = (tripId: string) => this.get<RiskEvent[]>(`/api/v1/trips/${tripId}/events`);
  trend = (deviceId: string, days = 30) =>
    this.get<TrendPoint[]>(`/api/v1/drivers/${deviceId}/trend?days=${days}`);
  /** Habits, risky hours, trend and coaching; 404 on an API from before this endpoint. */
  profile = (deviceId: string, days = 30) =>
    this.get<DriverProfile>(`/api/v1/drivers/${deviceId}/profile?days=${days}`);
  openSos = () => this.get<Sos[]>('/api/v1/sos/open');
  ackSos = (id: string) => this.get<{ status: string }>(`/api/v1/sos/${id}/ack`, 'POST');
  hotspots = (bbox: [number, number, number, number]) =>
    this.get<HotspotCell[]>(`/api/v1/hotspots?bbox=${bbox.map((x) => x.toFixed(4)).join(',')}`);
}

export const EVENT_LABELS: Record<string, string> = {
  long_blink: 'Long blink',
  microsleep: 'Microsleep',
  yawn: 'Yawning',
  head_nod: 'Head nod',
  look_away: 'Looking away',
  face_lost: 'Face not visible',
  harsh_brake: 'Harsh braking',
  rapid_accel: 'Rapid acceleration',
  sharp_turn: 'Sharp turn',
  swerve: 'Swerving',
  speeding: 'Speeding',
  rash_driving: 'Rash driving',
  phone_use: 'Phone use while moving',
  lane_weave: 'Lane weaving',
  break_reminder: 'Break reminder',
  alert_raised: 'Alert raised',
  alert_cleared: 'Alert cleared',
  im_ok: "Driver pressed I'm OK",
  rest_suggested: 'Rest suggested',
  sos: 'SOS',
};

/** Safety band for a 0–100 score, always shown with a text label, never colour alone. */
export function safetyBand(score: number | null): {
  label: string;
  tone: 'good' | 'warning' | 'critical' | 'none';
} {
  if (score == null) return { label: 'No trips', tone: 'none' };
  if (score >= 80) return { label: 'Safe', tone: 'good' };
  if (score >= 60) return { label: 'Needs attention', tone: 'warning' };
  return { label: 'At risk', tone: 'critical' };
}

export function timeAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export const HABIT_LABELS: Record<HabitKey, string> = {
  harsh: 'Harsh braking, acceleration, turns',
  rash: 'Rash driving',
  speeding: 'Speeding episodes',
  distraction: 'Distraction (looking away, phone)',
  fatigue: 'Tiredness signs',
};

/** Below this much driving in an hour of the day, its sign rate is not shown (as on the phone). */
export const MIN_HOUR_DRIVING_MIN = 20;

/** Tiredness signs per hour of driving for each hour of the day; null where there is too little driving. */
export function signRates(p: Pick<DriverProfile, 'fatigue_by_hour' | 'driving_min_by_hour'>) {
  return p.driving_min_by_hour.map((min, h) =>
    min >= MIN_HOUR_DRIVING_MIN ? Math.round((p.fatigue_by_hour[h] / (min / 60)) * 10) / 10 : null,
  );
}

export const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;
