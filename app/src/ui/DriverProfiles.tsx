/**
 * Settings → Drivers on this phone. The advanced features are always on (11 Dec 2026); the only
 * choices left are whose personal baseline a trip belongs to, and deleting what was learned.
 * Only reachable from Home, i.e. before a trip, never while driving (spec §7.10).
 */
import { useEffect, useState } from 'react';
import { uuid } from '../lib/math';
import { computeStatus, createProfile } from '../personalization/baselineEngine';
import { deleteBaseline, listBaselines, saveBaseline } from '../personalization/baselineRepository';
import type { Settings } from '../sync/db';
import type { PersonalBaselineProfile } from '../types';
import { DriverMetrics } from './DriverMetrics';

const STATUS_LABEL: Record<string, string> = {
  collecting: 'Learning',
  provisional: 'Learning',
  active: 'Active',
  stale: 'Needs refresh',
  disabled: 'Off',
};

export function DriverProfiles({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (s: Settings) => void;
}) {
  const [profiles, setProfiles] = useState<PersonalBaselineProfile[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const reload = () =>
    listBaselines()
      .then(setProfiles)
      .catch(() => setProfiles([]));
  useEffect(() => {
    void reload();
  }, []);

  const addProfile = async () => {
    const p = createProfile(`Driver ${profiles.length + 1}`, uuid(), new Date());
    await saveBaseline(p);
    await reload();
    onChange({ ...settings, activeBaselineProfileId: p.profileId });
  };

  const rename = async (p: PersonalBaselineProfile) => {
    const name = window.prompt('Driver name', p.driverLocalId)?.trim();
    if (!name || name === p.driverLocalId) return;
    await saveBaseline({ ...p, driverLocalId: name.slice(0, 40), updatedAt: new Date().toISOString() });
    await reload();
  };

  const remove = async (id: string) => {
    await deleteBaseline(id);
    setConfirmDelete(null);
    await reload();
    if (settings.activeBaselineProfileId === id) onChange({ ...settings, activeBaselineProfileId: null });
  };

  return (
    <div className="flex flex-col gap-2 text-xs text-slate-300">
      <p>
        Sajag learns each driver&apos;s usual eyes, blinks and head movement on this phone (numbers only,
        nothing uploaded) and compares after about 5 trips. The 10-second calibration at the start of every
        trip already sets the alarm thresholds for whoever is driving.
      </p>
      {profiles.length === 0 && (
        <p className="text-slate-400">
          No drivers yet: the first trip learns {settings.driverName?.trim() || 'Driver 1'} automatically, and
          a new face becomes a new driver.
        </p>
      )}
      <ul className="flex flex-col gap-1">
        {profiles.map((p) => {
          const st = computeStatus(p, new Date());
          const active = settings.activeBaselineProfileId === p.profileId;
          return (
            <li key={p.profileId} className="flex flex-col">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="baseline-profile"
                    checked={active}
                    onChange={() => onChange({ ...settings, activeBaselineProfileId: p.profileId })}
                  />
                  <span>
                    {p.driverLocalId} · {STATUS_LABEL[st]} · {p.eligibleTripCount} trip(s)
                  </span>
                </label>
                {confirmDelete === p.profileId ? (
                  <span className="flex gap-1">
                    <button className="rounded bg-red-700 px-2 py-1" onClick={() => void remove(p.profileId)}>
                      Delete
                    </button>
                    <button className="rounded bg-slate-700 px-2 py-1" onClick={() => setConfirmDelete(null)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <span className="flex gap-1">
                    <button
                      className={`rounded px-2 py-1 ${open === p.profileId ? 'bg-sky-700' : 'bg-slate-700'}`}
                      aria-expanded={open === p.profileId}
                      onClick={() => setOpen(open === p.profileId ? null : p.profileId)}
                    >
                      Metrics
                    </button>
                    <button className="rounded bg-slate-700 px-2 py-1" onClick={() => void rename(p)}>
                      Rename
                    </button>
                    <button
                      className="rounded bg-slate-700 px-2 py-1"
                      onClick={() => setConfirmDelete(p.profileId)}
                    >
                      Delete
                    </button>
                  </span>
                )}
              </div>
              {open === p.profileId && <DriverMetrics profile={p} />}
            </li>
          );
        })}
      </ul>
      <button className="self-start rounded bg-slate-700 px-3 py-1" onClick={() => void addProfile()}>
        + Add driver
      </button>
    </div>
  );
}
