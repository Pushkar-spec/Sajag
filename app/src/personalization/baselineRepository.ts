/**
 * Local storage of personal baselines (spec §4.9) in IndexedDB store `personal_baselines`.
 * Nothing here is synced. Every record is validated on read; a record that fails validation is
 * ignored (personalization off for that driver) while safety monitoring carries on unchanged.
 * Deleting a profile cascades to its trip insights.
 */
import { db } from '../sync/db';
import type { PersonalBaselineProfile } from '../types';
import { METRIC_IDS } from './metrics';

const STATUSES = new Set(['collecting', 'provisional', 'active', 'stale', 'disabled']);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isNumOrNull = (x: unknown) => x === null || isNum(x);

/** Returns the profile if it is a valid schema-v1 record, else null. Pure. */
export function validateProfile(x: unknown): PersonalBaselineProfile | null {
  if (!x || typeof x !== 'object') return null;
  const p = x as Record<string, unknown>;
  if (p.schemaVersion !== 1) return null;
  if (typeof p.profileId !== 'string' || typeof p.driverLocalId !== 'string') return null;
  if (typeof p.status !== 'string' || !STATUSES.has(p.status)) return null;
  if (!isNum(p.eligibleTripCount) || !isNum(p.excludedTripCount) || !isNum(p.baselineVersion)) return null;
  if (!p.metrics || typeof p.metrics !== 'object' || !p.samples || typeof p.samples !== 'object') return null;
  const known = new Set<string>(METRIC_IDS);
  for (const [k, m] of Object.entries(p.metrics as Record<string, unknown>)) {
    if (!known.has(k) || !m || typeof m !== 'object') return null;
    const mm = m as Record<string, unknown>;
    if (!isNum(mm.median) || !isNum(mm.mad) || !isNum(mm.sampleCount) || !isNum(mm.tripCount)) return null;
    if (!isNumOrNull(mm.p10) || !isNumOrNull(mm.p90)) return null;
    if (mm.center != null && !isNum(mm.center)) return null;
  }
  for (const [k, v] of Object.entries(p.samples as Record<string, unknown>)) {
    if (!known.has(k) || !Array.isArray(v) || !v.every(isNum)) return null;
  }
  if (p.tripCenters != null) {
    if (typeof p.tripCenters !== 'object') return null;
    for (const [k, v] of Object.entries(p.tripCenters as Record<string, unknown>)) {
      if (!known.has(k) || !Array.isArray(v) || !v.every(isNum)) return null;
    }
  }
  if (!Array.isArray(p.qualityNotes)) return null;
  if (p.faceSignature != null) {
    const f = p.faceSignature as Record<string, unknown>;
    if (f.version !== 1 || !isNum(f.n) || !Array.isArray(f.v) || !f.v.every(isNum)) return null;
  }
  let out = x as PersonalBaselineProfile;
  if (p.calibrationHistory != null) {
    // A broken history only loses the history, never the driver.
    const h = p.calibrationHistory as Record<string, unknown>;
    const ok = (v: unknown) => Array.isArray(v) && v.every(isNum);
    if (h.version !== 1 || !ok(h.earOpen) || !ok(h.marClosed))
      out = { ...out, calibrationHistory: undefined };
  }
  if (p.blinkRateTrips != null && !(Array.isArray(p.blinkRateTrips) && p.blinkRateTrips.every(isNum)))
    out = { ...out, blinkRateTrips: undefined };
  // A broken face code or saved calibration only loses that part, never the driver.
  if (p.faceDescriptor != null) {
    const f = p.faceDescriptor as Record<string, unknown>;
    if (f.version !== 1 || !isNum(f.n) || !Array.isArray(f.v) || f.v.length !== 128 || !f.v.every(isNum))
      out = { ...out, faceDescriptor: undefined };
  }
  if (p.savedCalibration != null) {
    const c = p.savedCalibration as Record<string, unknown>;
    const nums = ['earOpen', 'earClosedThreshold', 'marClosed', 'baseEarOpen', 'baseMarClosed', 'learnedMs'];
    if (c.version !== 1 || !nums.every((k) => isNum(c[k])) || !isNumOrNull(c.eyeModelThreshold))
      out = { ...out, savedCalibration: undefined };
  }
  return out;
}

export async function listBaselines(): Promise<PersonalBaselineProfile[]> {
  const all = await (await db()).getAll('personal_baselines');
  return all
    .map(validateProfile)
    .filter((p): p is PersonalBaselineProfile => p != null)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function loadBaseline(profileId: string): Promise<PersonalBaselineProfile | null> {
  return validateProfile(await (await db()).get('personal_baselines', profileId));
}

export async function saveBaseline(p: PersonalBaselineProfile) {
  await (await db()).put('personal_baselines', p);
}

/** Reset / delete: removes the statistics and the trip insights learned for this driver. */
export async function deleteBaseline(profileId: string) {
  const d = await db();
  const tx = d.transaction(['personal_baselines', 'trip_intelligence'], 'readwrite');
  await tx.objectStore('personal_baselines').delete(profileId);
  const idx = tx.objectStore('trip_intelligence').index('byProfile');
  for (const key of await idx.getAllKeys(profileId)) await tx.objectStore('trip_intelligence').delete(key);
  await tx.done;
}
