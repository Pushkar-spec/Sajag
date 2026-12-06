/**
 * Backend API client and payload mapping (docs/SPECIFICATION.md §3). Only scores, events and
 * coarse location are ever sent: these mappers are the single place that decides what leaves
 * the phone, so never add a field that could carry an image or landmarks.
 */
import type { DriverProfile } from '../profile/driverProfile';
import { LEGACY_EVENT_TYPES, type EventType, type RiskEvent, type TripSummary } from '../types';

export interface ApiEvent {
  id: string;
  trip_id: string;
  type: EventType;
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

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round3 = (x: number | null) => (x == null ? null : Math.round(x * 1000) / 1000);

export function toApiEvent(e: RiskEvent): ApiEvent {
  return {
    id: e.id,
    trip_id: e.tripId,
    type: e.type,
    started_at: e.startedAt,
    duration_ms: clamp(Math.round(e.durationMs), 0, 600_000),
    severity: clamp(e.severity, 0, 1),
    peak_value: e.peakValue,
    risk_score: clamp(e.riskScore, 0, 100),
    alert_level: e.alertLevel,
    speed_kmh: e.speedKmh == null ? null : clamp(e.speedKmh, 0, 250),
    lat: round3(e.lat),
    lon: round3(e.lon),
  };
}

/** `legacyOnly` keeps only the event types the first API release accepts in `counts`. */
export function toApiSummary(t: TripSummary, legacyOnly = false) {
  return {
    trip_id: t.tripId,
    ended_at: t.endedAt,
    distance_km: Math.max(0, t.distanceKm),
    duration_min: Math.max(0, t.durationMin),
    avg_risk: clamp(t.avgRisk, 0, 100),
    max_risk: clamp(t.maxRisk, 0, 100),
    counts: Object.fromEntries(
      Object.entries(t.counts).filter(
        ([k, n]) => (n ?? 0) > 0 && (!legacyOnly || LEGACY_EVENT_TYPES.has(k as EventType)),
      ),
    ),
    safety_score: clamp(t.safetyScore, 0, 100),
  };
}

/** The driver profile as the API takes it (snake_case, numbers only, no media or location). */
export interface ApiDriverProfile {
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

export interface SosPayload {
  id: string;
  trip_id: string;
  risk_score: number;
  reasons: EventType[];
  /** Full precision is allowed for SOS only, so help can find the driver. */
  lat: number | null;
  lon: number | null;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
  /** 4xx (except 408/429) will not succeed on retry: drop instead of looping forever. */
  get permanent() {
    return this.status >= 400 && this.status < 500 && this.status !== 408 && this.status !== 429;
  }
}

export class ApiClient {
  constructor(
    readonly baseUrl: string,
    private readonly deviceKey: string | null,
    private readonly fetcher: typeof fetch = (...a) => fetch(...a),
  ) {}

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.deviceKey) headers['X-Device-Key'] = this.deviceKey;
    const res = await this.fetcher(`${this.baseUrl.replace(/\/$/, '')}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new ApiError(res.status, `${method} ${path} → HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  register(displayName: string, language: string, fleetCode?: string) {
    return this.request<{ device_id: string; device_key: string }>('POST', '/api/v1/devices/register', {
      display_name: displayName || 'Driver',
      language,
      ...(fleetCode ? { fleet_code: fleetCode } : {}),
    });
  }
  link(kind: 'family' | 'fleet', inviteCode: string) {
    return this.request<{ status: string }>('POST', '/api/v1/devices/me/links', {
      kind,
      invite_code: inviteCode,
    });
  }
  startTrip(tripId: string, startedAt: string) {
    return this.request('POST', '/api/v1/trips', { trip_id: tripId, started_at: startedAt });
  }
  sendEvents(events: ApiEvent[]) {
    return this.request<{ accepted: number; duplicates: number }>('POST', '/api/v1/events:batch', { events });
  }
  /**
   * Closes the trip. An older API rejects counts of event types it does not know (422): the
   * summary is then sent again with those counts left out, so the trip still closes.
   */
  async closeTrip(t: TripSummary) {
    const path = `/api/v1/trips/${t.tripId}/summary`;
    try {
      return await this.request('POST', path, toApiSummary(t));
    } catch (e) {
      const hasNew = Object.keys(t.counts).some((k) => !LEGACY_EVENT_TYPES.has(k as EventType));
      if (!(e instanceof ApiError && e.status === 422 && hasNew)) throw e;
      return this.request('POST', path, toApiSummary(t, true));
    }
  }
  sos(p: SosPayload) {
    return this.request<{ status: string; notified: number }>('POST', '/api/v1/sos', p);
  }
  eraseDevice() {
    return this.request('DELETE', '/api/v1/devices/me');
  }
  /** A t.me invite link: a contact who opens it and taps Start gets this driver's SOS alerts. */
  telegramInvite() {
    return this.request<{ url: string; bot: string; expires_at: string }>(
      'POST',
      '/api/v1/devices/me/telegram/invite',
    );
  }
  telegramContacts() {
    return this.request<{ name: string; linked_at: string }[]>('GET', '/api/v1/devices/me/telegram/contacts');
  }
  /**
   * Uploads the learned driver profile (numbers only). An older API without this endpoint answers
   * 404/405; callers treat that as "not supported yet" and carry on.
   */
  putProfile(p: ApiDriverProfile) {
    return this.request<{ status: string }>('PUT', '/api/v1/devices/me/profile', p);
  }
  telegramRemoveAll() {
    return this.request('DELETE', '/api/v1/devices/me/telegram/contacts');
  }
}

const fin = (x: number | null, lo: number, hi: number) =>
  x == null || !Number.isFinite(x) ? null : Math.min(hi, Math.max(lo, x));

/** Maps the on-phone profile to the API payload, clamped to the server's bounds. */
export function toApiProfile(p: DriverProfile, risky: number[]): ApiDriverProfile {
  const hours24 = (a: number[], hi: number) =>
    Array.from({ length: 24 }, (_, h) => fin(a[h] ?? 0, 0, hi) ?? 0);
  return {
    trips: Math.max(0, Math.min(100_000, Math.round(p.trips))),
    driving_hours: fin(p.drivingHours, 0, 100_000) ?? 0,
    updated_at: p.updatedAt,
    ear_open: fin(p.earOpen, 0, 1),
    ear_closed_threshold: fin(p.earClosedThreshold, 0, 1),
    mar_closed: fin(p.marClosed, 0, 2),
    perclos_normal: fin(p.perclosNormal, 0, 1),
    tiring_onset_min: fin(p.tiringOnsetMin, 0, 1440),
    risky_hours: risky.filter((h) => Number.isInteger(h) && h >= 0 && h < 24).slice(0, 24),
    fatigue_by_hour: hours24(p.fatigueByHour, 100_000),
    driving_min_by_hour: hours24(p.drivingMinByHour, 1_000_000),
    harsh_per_hour: fin(p.harshPerHour, 0, 1000),
    speeding_min_per_hour: fin(p.speedingMinPerHour, 0, 60),
    distraction_per_hour: fin(p.distractionPerHour, 0, 1000),
    fatigue_per_hour: fin(p.fatiguePerHour, 0, 1000),
    safety_avg: fin(p.safetyAvg, 0, 100),
  };
}
