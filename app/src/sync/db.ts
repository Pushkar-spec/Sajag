/**
 * On-device storage in IndexedDB (docs/SPECIFICATION.md §6): settings and calibration profile,
 * trips, events, the SOS outbox and the OSM speed-limit cache. Recordings are downloaded by
 * the user and never stored here. `sent` / `synced` flags drive the offline sync queue.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { CalibrationProfile, Language, RiskEvent, SleepBand, TripSummary } from '../types';
import { emptyProfile, type DriverProfile } from '../profile/driverProfile';
import type { LimitCache, SpeedLimit } from '../pipeline/speed/speedLimit';
import type { SosPayload } from './api';
import type { SyncStore } from './SyncWorker';

export interface Settings {
  consentAt: string;
  language: Language;
  driverName: string;
  emergencyContact: string;
  /**
   * Ambulance / emergency service number for the SOS (optional). Sajag never calls or texts it
   * on its own: the driver or the backend notifier does. Demo: a teammate's number, never 108.
   */
  emergencyService?: string;
  simulatedSpeedKmh: number | null;
  showDebug: boolean;
  /** AI eye check: eye-state model as a second opinion on eye closure (missing = on). */
  eyeModel?: boolean;
  /** AI driving check: the 1D-CNN adds driving events the rules miss (missing = on). */
  drivingModel?: boolean;
  /** Pre-trip check: last night's sleep, and when it was answered (it counts for 16 hours). */
  lastSleep?: { band: SleepBand; at: string } | null;
  /** Demo only: let a replay send a real SOS (shows the SOS on the dashboard during the pitch). */
  allowReplaySos?: boolean;
  /** Sajag cloud (optional). Without it the app works fully offline and nothing is synced. */
  backendUrl?: string | null;
  deviceId?: string | null;
  deviceKey?: string | null;
}

type StoredEvent = RiskEvent & { sent: 0 | 1; updatedAt: number };
type StoredTrip = TripSummary & { synced?: 0 | 1 };

interface SajagDB extends DBSchema {
  profile: { key: string; value: unknown };
  trips: { key: string; value: StoredTrip };
  events: { key: string; value: StoredEvent; indexes: { byTrip: string; bySent: number } };
  osm_cache: { key: string; value: SpeedLimit };
  outbox: { key: string; value: SosPayload };
}

let dbp: Promise<IDBPDatabase<SajagDB>> | null = null;

export function db() {
  dbp ??= openDB<SajagDB>('sajag', 2, {
    upgrade(d, oldVersion) {
      if (oldVersion < 1) {
        d.createObjectStore('profile');
        d.createObjectStore('trips', { keyPath: 'tripId' });
        const ev = d.createObjectStore('events', { keyPath: 'id' });
        ev.createIndex('byTrip', 'tripId');
        ev.createIndex('bySent', 'sent');
        d.createObjectStore('osm_cache');
      }
      if (oldVersion < 2) d.createObjectStore('outbox', { keyPath: 'id' });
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

/** Upserts an event; any change makes it unsent again so the final version is what syncs. */
export async function putEvent(e: RiskEvent) {
  const d = await db();
  const prev = await d.get('events', e.id);
  const same =
    prev &&
    prev.durationMs === e.durationMs &&
    prev.severity === e.severity &&
    prev.peakValue === e.peakValue;
  if (same) return;
  await d.put('events', { ...e, sent: 0, updatedAt: Date.now() });
}
export async function tripEvents(tripId: string): Promise<RiskEvent[]> {
  return (await db()).getAllFromIndex('events', 'byTrip', tripId);
}
export async function putTrip(t: TripSummary) {
  await (await db()).put('trips', { ...t, synced: 0 });
}
export async function listTrips(): Promise<TripSummary[]> {
  const all = await (await db()).getAll('trips');
  return all.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
export async function queueSos(p: SosPayload) {
  await (await db()).put('outbox', p);
}

/** What Sajag has learned about this driver over past trips (numbers only, on the phone). */
export async function loadDriverProfile(): Promise<DriverProfile> {
  const p = (await (await db()).get('profile', 'driver')) as DriverProfile | undefined;
  return p?.version === 1 ? p : emptyProfile();
}
export async function saveDriverProfile(p: DriverProfile) {
  await (await db()).put('profile', p, 'driver');
}
/** "Forget what Sajag learned": starts the profile again from scratch. */
export async function resetDriverProfile(): Promise<DriverProfile> {
  const p = emptyProfile();
  await saveDriverProfile(p);
  return p;
}

/** The pre-trip sleep answer if it was given in the last 16 hours. */
export function currentSleep(s: Settings, now = Date.now()): SleepBand | null {
  const ls = s.lastSleep;
  if (!ls) return null;
  return now - Date.parse(ls.at) <= 16 * 3600_000 ? ls.band : null;
}

export const idbLimitCache: LimitCache = {
  async get(key) {
    return (await db()).get('osm_cache', key);
  },
  async put(key, v) {
    await (await db()).put('osm_cache', v, key);
  },
};

export const idbSyncStore: SyncStore = {
  async unsentEvents() {
    return (await db()).getAllFromIndex('events', 'bySent', 0);
  },
  async markEventsSent(ids) {
    const tx = (await db()).transaction('events', 'readwrite');
    for (const id of ids) {
      const e = await tx.store.get(id);
      if (e) await tx.store.put({ ...e, sent: 1 });
    }
    await tx.done;
  },
  async unsyncedTrips() {
    return (await (await db()).getAll('trips')).filter((t) => t.synced !== 1);
  },
  async markTripSynced(tripId) {
    const d = await db();
    const t = await d.get('trips', tripId);
    if (t) await d.put('trips', { ...t, synced: 1 });
  },
  async pendingSos() {
    return (await db()).getAll('outbox');
  },
  async removeSos(id) {
    await (await db()).delete('outbox', id);
  },
};
