/**
 * Wires the optional Sajag cloud: one SyncWorker per app session, the SOS fast path, and
 * device registration / linking from Settings. Without a backend URL nothing leaves the phone.
 */
import { uuid } from '../lib/math';
import { LEGACY_EVENT_TYPES, type RiskState } from '../types';
import { riskyHours, type DriverProfile } from '../profile/driverProfile';
import { ApiClient, ApiError, toApiProfile, type SosPayload } from './api';
import { idbSyncStore, queueSos, saveSettings, type Settings } from './db';
import { SyncWorker } from './SyncWorker';

let worker: SyncWorker | null = null;
let workerKey = '';

export function isConnected(s: Settings): boolean {
  return !!(s.backendUrl && s.deviceKey);
}

export function clientFor(s: Settings): ApiClient | null {
  return isConnected(s) ? new ApiClient(s.backendUrl!, s.deviceKey!) : null;
}

/** Starts (or restarts) background sync for the current settings. */
export function startSync(s: Settings): SyncWorker | null {
  const key = `${s.backendUrl}|${s.deviceKey}`;
  if (worker && workerKey === key) return worker;
  worker?.stop();
  worker = null;
  const api = clientFor(s);
  if (!api) return null;
  worker = new SyncWorker(api, idbSyncStore);
  workerKey = key;
  worker.start();
  return worker;
}

export function syncNow() {
  worker?.kick();
}

export function syncStatus() {
  return worker ? { lastSyncAt: worker.lastSyncAt, lastError: worker.lastError } : null;
}

export async function connectDevice(s: Settings, backendUrl: string, fleetCode?: string): Promise<Settings> {
  const url = backendUrl.trim().replace(/\/$/, '');
  const res = await new ApiClient(url, null).register(
    s.driverName,
    s.language,
    fleetCode?.trim() || undefined,
  );
  const next: Settings = { ...s, backendUrl: url, deviceId: res.device_id, deviceKey: res.device_key };
  await saveSettings(next);
  return next;
}

export async function linkViewer(s: Settings, kind: 'family' | 'fleet', code: string) {
  const api = clientFor(s);
  if (!api) throw new Error('Connect to Sajag cloud first');
  await api.link(kind, code.trim());
}

function telegramError(e: unknown): Error {
  if (e instanceof ApiError && e.status === 503)
    return new Error('Telegram alerts are not set up on the server yet.');
  if (e instanceof ApiError && e.status === 502)
    return new Error('Telegram is not reachable: check the bot key on the server.');
  return e instanceof Error ? e : new Error(String(e));
}

/** Telegram SOS alerts: an invite link to share, the contacts who opted in, and removing them. */
export const telegram = {
  async invite(s: Settings) {
    const api = clientFor(s);
    if (!api) throw new Error('Connect to Sajag cloud first');
    return api.telegramInvite().catch((e) => Promise.reject(telegramError(e)));
  },
  async contacts(s: Settings) {
    const api = clientFor(s);
    if (!api) return [];
    return api.telegramContacts().catch((e) => Promise.reject(telegramError(e)));
  },
  async removeAll(s: Settings) {
    const api = clientFor(s);
    if (api) await api.telegramRemoveAll().catch((e) => Promise.reject(telegramError(e)));
  },
};

/**
 * Uploads the learned driver profile for the fleet / family dashboard (best effort). An API that
 * does not have the endpoint yet (404 / 405) is fine: the profile stays on the phone.
 */
export async function uploadProfile(s: Settings, p: DriverProfile): Promise<boolean> {
  const api = clientFor(s);
  if (!api || p.trips === 0) return false;
  try {
    await api.putProfile(toApiProfile(p, riskyHours(p)));
    return true;
  } catch {
    return false;
  }
}

/** Deletes the device and all its data on the server (right to erase), then disconnects. */
export async function eraseCloudData(s: Settings): Promise<Settings> {
  const api = clientFor(s);
  if (api) await api.eraseDevice();
  worker?.stop();
  worker = null;
  const next: Settings = { ...s, backendUrl: null, deviceId: null, deviceKey: null };
  await saveSettings(next);
  return next;
}

/**
 * SOS fast path: queue first (so it survives a crash or no signal), then try to deliver now.
 * Returns how many viewers were notified, or null if it could not be delivered yet.
 */
export async function sendSos(
  s: Settings,
  tripId: string,
  state: RiskState,
  pos: { lat: number | null; lon: number | null },
): Promise<number | null> {
  if (!isConnected(s)) return null;
  const p: SosPayload = {
    id: uuid(),
    trip_id: tripId,
    risk_score: Math.round(Math.min(100, Math.max(0, state.risk))),
    // Only types every API version accepts: a newer reason must never get an SOS rejected.
    reasons: state.reasons.filter((r) => LEGACY_EVENT_TYPES.has(r)).slice(0, 20),
    lat: pos.lat,
    lon: pos.lon,
  };
  await queueSos(p);
  try {
    const r = await clientFor(s)!.sos(p);
    await idbSyncStore.removeSos(p.id);
    return r.notified;
  } catch {
    syncNow();
    return null;
  }
}
