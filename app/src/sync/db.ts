/**
 * On-device storage in IndexedDB (docs/SPECIFICATION.md §6): profile, trips, events,
 * OSM speed-limit cache. Recordings are downloaded by the user and never stored for sync.
 * The `sent` flag on events is used by the offline sync queue (Phase 2).
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { CalibrationProfile, Language, RiskEvent, TripSummary } from '../types';
import type { LimitCache, SpeedLimit } from '../pipeline/speed/speedLimit';

export interface Settings {
  consentAt: string;
  language: Language;
  driverName: string;
  emergencyContact: string;
  simulatedSpeedKmh: number | null;
  showDebug: boolean;
}

interface SajagDB extends DBSchema {
  profile: { key: string; value: unknown };
  trips: { key: string; value: TripSummary };
  events: { key: string; value: RiskEvent & { sent: 0 | 1 }; indexes: { byTrip: string; bySent: number } };
  osm_cache: { key: string; value: SpeedLimit };
}

let dbp: Promise<IDBPDatabase<SajagDB>> | null = null;

export function db() {
  dbp ??= openDB<SajagDB>('sajag', 1, {
    upgrade(d) {
      d.createObjectStore('profile');
      d.createObjectStore('trips', { keyPath: 'tripId' });
      const ev = d.createObjectStore('events', { keyPath: 'id' });
      ev.createIndex('byTrip', 'tripId');
      ev.createIndex('bySent', 'sent');
      d.createObjectStore('osm_cache');
    },
  });
  return dbp;
}

export async function loadSettings(): Promise<Settings | undefined> {
  return (await (await db()).get('profile', 'settings')) as Settings | undefined;
}
export async function saveSettings(s: Settings) {
  await (await db()).put('profile', s, 'settings');
}
export async function loadCalibration(): Promise<CalibrationProfile | undefined> {
  return (await (await db()).get('profile', 'me')) as CalibrationProfile | undefined;
}
export async function saveCalibration(p: CalibrationProfile) {
  await (await db()).put('profile', p, 'me');
}

export async function putEvent(e: RiskEvent) {
  const d = await db();
  await d.put('events', { ...e, sent: 0 });
}
export async function tripEvents(tripId: string): Promise<RiskEvent[]> {
  return (await db()).getAllFromIndex('events', 'byTrip', tripId);
}
export async function putTrip(t: TripSummary) {
  await (await db()).put('trips', t);
}
export async function listTrips(): Promise<TripSummary[]> {
  const all = await (await db()).getAll('trips');
  return all.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export const idbLimitCache: LimitCache = {
  async get(key) {
    return (await db()).get('osm_cache', key);
  },
  async put(key, v) {
    await (await db()).put('osm_cache', v, key);
  },
};
