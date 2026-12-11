/**
 * Backend API client and payload mapping (docs/SPECIFICATION.md §3). Only scores, events and
 * coarse location are ever sent: these mappers are the single place that decides what leaves
 * the phone, so never add a field that could carry an image or landmarks.
 */
import type { EventType, RiskEvent, TripSummary } from '../types';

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

export function toApiSummary(t: TripSummary) {
  return {
    trip_id: t.tripId,
    ended_at: t.endedAt,
    distance_km: Math.max(0, t.distanceKm),
    duration_min: Math.max(0, t.durationMin),
    avg_risk: clamp(t.avgRisk, 0, 100),
    max_risk: clamp(t.maxRisk, 0, 100),
    counts: Object.fromEntries(Object.entries(t.counts).filter(([, n]) => (n ?? 0) > 0)),
    safety_score: clamp(t.safetyScore, 0, 100),
  };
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
  closeTrip(t: TripSummary) {
    return this.request('POST', `/api/v1/trips/${t.tripId}/summary`, toApiSummary(t));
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
  telegramRemoveAll() {
    return this.request('DELETE', '/api/v1/devices/me/telegram/contacts');
  }
}
