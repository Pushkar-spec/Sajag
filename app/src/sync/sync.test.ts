import { describe, expect, it, vi } from 'vitest';
import type { RiskEvent, TripSummary } from '../types';
import { ApiClient, toApiEvent, toApiProfile, type SosPayload } from './api';
import { emptyProfile } from '../profile/driverProfile';
import { LEGACY_EVENT_TYPES } from '../types';
import { SyncWorker, type SyncStore } from './SyncWorker';
import { telegram } from './cloud';
import type { Settings } from './db';

const ev = (id: string, o: Partial<RiskEvent & { updatedAt: number }> = {}) => ({
  id,
  tripId: 'trip-1',
  type: 'harsh_brake' as const,
  startedAt: '2026-12-05T10:00:00.000Z',
  durationMs: 700_000,
  severity: 0.6,
  peakValue: -0.5,
  riskScore: 45,
  alertLevel: 1 as const,
  speedKmh: 42,
  lat: 12.97194,
  lon: 77.59369,
  updatedAt: 0,
  ...o,
});

class MemStore implements SyncStore {
  events = new Map<string, ReturnType<typeof ev> & { sent: boolean }>();
  trips: (TripSummary & { synced: boolean })[] = [];
  sos: SosPayload[] = [];
  async unsentEvents() {
    return [...this.events.values()].filter((e) => !e.sent);
  }
  async markEventsSent(ids: string[]) {
    ids.forEach((id) => (this.events.get(id)!.sent = true));
  }
  async unsyncedTrips() {
    return this.trips.filter((t) => !t.synced);
  }
  async markTripSynced(id: string) {
    this.trips.find((t) => t.tripId === id)!.synced = true;
  }
  async pendingSos() {
    return this.sos;
  }
  async removeSos(id: string) {
    this.sos = this.sos.filter((s) => s.id !== id);
  }
}

function fakeServer(fail = 0) {
  const calls: { path: string; body: unknown }[] = [];
  let failures = fail;
  const fetcher = (async (url: string, init: RequestInit) => {
    if (failures > 0) {
      failures -= 1;
      return new Response('down', { status: 503 });
    }
    calls.push({ path: new URL(url).pathname, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ accepted: 1, duplicates: 0, status: 'ok', notified: 1 }));
  }) as unknown as typeof fetch;
  return { calls, api: new ApiClient('https://api.test', 'key', fetcher) };
}

describe('payload mapping', () => {
  it('clamps duration and rounds location to ~100 m', () => {
    const a = toApiEvent(ev('a'));
    expect(a.duration_ms).toBe(600_000);
    expect(a.lat).toBe(12.972);
    expect(Object.keys(a)).not.toContain('frame');
  });
});

describe('SyncWorker', () => {
  it('sends only settled events, then trip summaries, SOS first', async () => {
    const store = new MemStore();
    store.events.set('old', { ...ev('old', { updatedAt: 0 }), sent: false });
    store.events.set('fresh', { ...ev('fresh', { tripId: 'trip-2', updatedAt: 100_000 }), sent: false });
    store.sos.push({ id: 's1', trip_id: 'trip-1', risk_score: 90, reasons: ['microsleep'], lat: 1, lon: 2 });
    const { calls, api } = fakeServer();
    const w = new SyncWorker(api, store, () => 110_000);
    const r = await w.syncOnce();
    expect(r).toEqual({ events: 1, trips: 0, sos: 1 });
    expect(calls.map((c) => c.path)).toEqual(['/api/v1/sos', '/api/v1/events:batch']);
    expect(store.events.get('fresh')!.sent).toBe(false);
  });

  it('a finished trip flushes its events and closes the trip', async () => {
    const store = new MemStore();
    store.events.set('e', { ...ev('e', { updatedAt: 1e12 }), sent: false });
    store.trips.push({
      tripId: 'trip-1',
      startedAt: '2026-12-05T10:00:00Z',
      endedAt: '2026-12-05T11:00:00Z',
      distanceKm: 30,
      durationMin: 60,
      avgRisk: 20,
      maxRisk: 70,
      counts: { harsh_brake: 1 },
      safetyScore: 90,
      synced: false,
    });
    const { calls, api } = fakeServer();
    await new SyncWorker(api, store, () => 0).syncOnce();
    expect(calls.map((c) => c.path)).toEqual([
      '/api/v1/events:batch',
      '/api/v1/trips',
      '/api/v1/trips/trip-1/summary',
    ]);
    expect(store.trips[0].synced).toBe(true);
  });

  it('backs off on server errors and keeps the queue', async () => {
    const store = new MemStore();
    store.events.set('e', { ...ev('e'), sent: false });
    const { api } = fakeServer(5);
    const w = new SyncWorker(api, store, () => 1e9);
    await w.tick();
    await w.tick();
    expect(w.delayMs).toBe(60_000);
    expect(store.events.get('e')!.sent).toBe(false);
    expect(w.lastError).toMatch(/503/);
  });
});

describe('an API from before the new event types (strict schemas)', () => {
  /** Rejects, like the first release, any event type or count key it does not know, and profiles. */
  function oldServer() {
    const calls: { path: string; body: unknown; status: number }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      const body = init.body ? JSON.parse(String(init.body)) : null;
      const known = (t: string) => LEGACY_EVENT_TYPES.has(t as never);
      let status = 200;
      if (path === '/api/v1/devices/me/profile') status = 404;
      else if (path.endsWith('events:batch') && body.events.some((e: { type: string }) => !known(e.type)))
        status = 422;
      else if (path.endsWith('/summary') && Object.keys(body.counts).some((k) => !known(k))) status = 422;
      calls.push({ path, body, status });
      return new Response(JSON.stringify({ accepted: 1, duplicates: 0, status: 'ok' }), { status });
    }) as unknown as typeof fetch;
    return { calls, api: new ApiClient('https://api.test', 'key', fetcher) };
  }

  it('keeps core events and still closes a trip that had new event types', async () => {
    const store = new MemStore();
    store.events.set('a', { ...ev('a'), sent: false });
    store.events.set('b', { ...ev('b', { type: 'rash_driving' as never }), sent: false });
    store.trips.push({
      tripId: 'trip-1',
      startedAt: '2026-12-05T10:00:00Z',
      endedAt: '2026-12-05T11:00:00Z',
      distanceKm: 30,
      durationMin: 60,
      avgRisk: 20,
      maxRisk: 70,
      counts: { harsh_brake: 3, rash_driving: 1 },
      safetyScore: 80,
      synced: false,
    });
    const { calls, api } = oldServer();
    await new SyncWorker(api, store, () => 0).syncOnce();
    const ok = calls.filter((c) => c.status === 200).map((c) => c.path);
    expect(ok).toEqual(['/api/v1/events:batch', '/api/v1/trips', '/api/v1/trips/trip-1/summary']);
    const summary = calls.filter((c) => c.status === 200).at(-1)!.body as { counts: object };
    expect(summary.counts).toEqual({ harsh_brake: 3 });
    expect(store.trips[0].synced).toBe(true);
    expect([...store.events.values()].every((e) => e.sent)).toBe(true);
  });

  it('a profile upload to an old API fails quietly', async () => {
    const { api } = oldServer();
    await expect(api.putProfile(toApiProfile(emptyProfile(), []))).rejects.toMatchObject({ status: 404 });
  });
});

describe('telegram SOS alerts', () => {
  const s = {
    consentAt: '',
    language: 'en',
    driverName: 'Ravi',
    emergencyContact: '',
    simulatedSpeedKmh: null,
    showDebug: false,
    backendUrl: 'https://api.example',
    deviceId: 'd',
    deviceKey: 'k',
  } as Settings;

  it('asks the server for an invite link with the device key', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response(
        JSON.stringify({ url: 'https://t.me/SajagSosBot?start=abc', bot: 'SajagSosBot', expires_at: '' }),
      );
    });
    const r = await telegram.invite(s);
    expect(r.url).toBe('https://t.me/SajagSosBot?start=abc');
    expect(calls[0][0]).toBe('https://api.example/api/v1/devices/me/telegram/invite');
    expect((calls[0][1].headers as Record<string, string>)['X-Device-Key']).toBe('k');
    vi.unstubAllGlobals();
  });

  it('explains a server without a bot', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }));
    await expect(telegram.invite(s)).rejects.toThrow('not set up on the server');
    vi.unstubAllGlobals();
  });
});
