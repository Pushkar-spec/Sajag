/**
 * On-device storage in IndexedDB (docs/SPECIFICATION.md §6): settings and calibration profile,
 * trips, events, the SOS outbox and the OSM speed-limit cache. Recordings are downloaded by
 * the user and never stored here. `sent` / `synced` flags drive the offline sync queue.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  AlertDeliveryRecord,
  CalibrationProfile,
  Language,
  PersonalBaselineProfile,
  RiskEvent,
  TripSummary,
} from '../types';
import type { SajagFeatureFlags } from '../config/intelligence';
import type { LearningSettings } from '../config/learning';
import type { TripIntelligence } from '../intelligence/tripIntelligence';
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
  /**
   * Face sensor (iOS app only): 'camera' = front camera + MediaPipe (default, same as the PWA);
   * 'truedepth' = iPhone TrueDepth / ARKit face tracking. Ignored where TrueDepth is unavailable.
   */
  faceSensor?: 'camera' | 'truedepth';
  /**
   * TrueDepth only: night camera mode. 'auto' (default) switches once at the start of a trip if
   * the camera is already at its longest exposure; 'on' always; 'off' never.
   */
  tdNightCamera?: 'auto' | 'on' | 'off';
  /** TrueDepth only: eye-closure logic that decides ('adaptive' default, 'simple' = 11 Dec morning). */
  tdEyeLogic?: 'adaptive' | 'simple';
  /** Demo only: let a replay send a real SOS (shows the SOS on the dashboard during the pitch). */
  allowReplaySos?: boolean;
  /** Sajag cloud (optional). Without it the app works fully offline and nothing is synced. */
  backendUrl?: string | null;
  deviceId?: string | null;
  deviceKey?: string | null;
  /** Advanced intelligence feature flags (missing = all off). */
  intelligence?: Partial<SajagFeatureFlags>;
  /** Personal baseline: the local driver profile used for trips (explicit choice, no face ID). */
  activeBaselineProfileId?: string | null;
  /** Adaptive delivery: L1 voice prompt (missing = on) and L1 vibration (missing = off). */
  l1Voice?: boolean;
  l1Haptic?: boolean;
  /** Learning times (fatigue trend start, reminder gap, trips before a profile is used). */
  learning?: Partial<LearningSettings>;
}

type StoredEvent = RiskEvent & { sent: 0 | 1; updatedAt: number };
type StoredTrip = TripSummary & { synced?: 0 | 1 };

interface SajagDB extends DBSchema {
  profile: { key: string; value: unknown };
  trips: { key: string; value: StoredTrip };
  events: { key: string; value: StoredEvent; indexes: { byTrip: string; bySent: number } };
  osm_cache: { key: string; value: SpeedLimit };
  outbox: { key: string; value: SosPayload };
  /** Personal baselines: local only, never synced (docs/ADVANCED_INTELLIGENCE.md). */
  personal_baselines: { key: string; value: PersonalBaselineProfile };
  /** Per-trip trend, context and baseline insights: local only. */
  trip_intelligence: { key: string; value: TripIntelligence; indexes: { byProfile: string } };
  /** Alert delivery outcomes for evaluation: local only. */
  alert_history: { key: string; value: AlertDeliveryRecord };
}

let dbp: Promise<IDBPDatabase<SajagDB>> | null = null;

export function db() {
  dbp ??= openDB<SajagDB>('sajag', 3, {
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
      // v3 (10 Dec): advanced intelligence stores. Additive only: existing data is untouched.
      if (oldVersion < 3) {
        d.createObjectStore('personal_baselines', { keyPath: 'profileId' });
        const ti = d.createObjectStore('trip_intelligence', { keyPath: 'tripId' });
        ti.createIndex('byProfile', 'profileId');
        d.createObjectStore('alert_history', { keyPath: 'id' });
      }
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

// ---------- Advanced intelligence (local only, never synced) ----------

export async function putTripIntelligence(r: TripIntelligence) {
  await (await db()).put('trip_intelligence', r);
}
export async function getTripIntelligence(tripId: string): Promise<TripIntelligence | undefined> {
  return (await db()).get('trip_intelligence', tripId);
}
/** Appends delivery records and keeps only the newest `max`. */
export async function putAlertRecords(records: AlertDeliveryRecord[], max: number) {
  const d = await db();
  const tx = d.transaction('alert_history', 'readwrite');
  for (const r of records) await tx.store.put(r);
  const all = await tx.store.getAll();
  if (all.length > max) {
    all.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    for (const r of all.slice(0, all.length - max)) await tx.store.delete(r.id);
  }
  await tx.done;
}
