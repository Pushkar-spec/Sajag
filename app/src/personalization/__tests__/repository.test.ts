/** IndexedDB v3 migration, baseline persistence and cascade delete (spec §4.9, §9.4). */
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it } from 'vitest';
import { getTripIntelligence, loadSettings, putAlertRecords, putTripIntelligence, db } from '../../sync/db';
import { createProfile } from '../baselineEngine';
import { deleteBaseline, listBaselines, loadBaseline, saveBaseline } from '../baselineRepository';
import type { TripIntelligence } from '../../intelligence/tripIntelligence';
import { DEFAULT_FLAGS } from '../../config/intelligence';

const rec = (tripId: string, profileId: string | null): TripIntelligence => ({
  tripId,
  profileId,
  createdAt: '2026-12-10T10:00:00Z',
  flags: DEFAULT_FLAGS,
  baseline: null,
  trend: null,
  context: null,
  alerts: null,
  errors: {},
});

describe('local intelligence storage', () => {
  it('upgrades a v2 database without touching existing data', async () => {
    const v2 = await openDB('sajag', 2, {
      upgrade(d) {
        d.createObjectStore('profile');
        d.createObjectStore('trips', { keyPath: 'tripId' });
        const ev = d.createObjectStore('events', { keyPath: 'id' });
        ev.createIndex('byTrip', 'tripId');
        ev.createIndex('bySent', 'sent');
        d.createObjectStore('osm_cache');
        d.createObjectStore('outbox', { keyPath: 'id' });
      },
    });
    await v2.put('profile', { language: 'en', driverName: 'x' }, 'settings');
    v2.close();
    const d = await db();
    expect(d.version).toBe(3);
    expect([...d.objectStoreNames]).toEqual(
      expect.arrayContaining(['personal_baselines', 'trip_intelligence', 'alert_history', 'events']),
    );
    expect((await loadSettings())?.language).toBe('en');
  });

  it('saves, lists, ignores corrupted records and cascades deletion', async () => {
    const a = createProfile('Driver 1', 'a', new Date('2026-12-01T00:00:00Z'));
    const b = createProfile('Driver 2', 'b', new Date('2026-12-02T00:00:00Z'));
    await saveBaseline(a);
    await saveBaseline(b);
    await (await db()).put('personal_baselines', { ...a, profileId: 'bad', schemaVersion: 9 } as never);
    expect((await listBaselines()).map((p) => p.profileId)).toEqual(['a', 'b']);
    expect(await loadBaseline('bad')).toBeNull();
    await putTripIntelligence(rec('t1', 'a'));
    await putTripIntelligence(rec('t2', 'b'));
    await deleteBaseline('a');
    expect(await loadBaseline('a')).toBeNull();
    expect(await getTripIntelligence('t1')).toBeUndefined();
    expect(await getTripIntelligence('t2')).toBeDefined();
    expect(await loadBaseline('b')).not.toBeNull();
  });

  it('keeps only the newest alert records', async () => {
    const r = (i: number) => ({
      id: `r${i}`,
      instanceId: 'x',
      alertLevel: 1 as const,
      selectedChannels: [],
      promptKey: 'l1_drowsy',
      startedAt: new Date(Date.UTC(2026, 11, 10, 0, i)).toISOString(),
      acknowledgedAt: null,
      dismissedAt: null,
      outcome: 'unknown' as const,
      policyVersion: 'v',
    });
    await putAlertRecords([r(1), r(2), r(3)], 2);
    const all = await (await db()).getAll('alert_history');
    expect(all.map((x) => x.id).sort()).toEqual(['r2', 'r3']);
  });
});
