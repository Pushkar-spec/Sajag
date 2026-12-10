/**
 * Settings → Advanced intelligence (beta). Only reachable from Home, i.e. before a trip, never
 * while driving (spec §7.10). Explains what each capability does, what is learned, what never
 * leaves the phone, and which alerts can never be turned off.
 */
import { useEffect, useState } from 'react';
import { resolveFlags, type SajagFeatureFlags } from '../config/intelligence';
import { uuid } from '../lib/math';
import { computeStatus, createProfile } from '../personalization/baselineEngine';
import { deleteBaseline, listBaselines, saveBaseline } from '../personalization/baselineRepository';
import type { Settings } from '../sync/db';
import type { PersonalBaselineProfile } from '../types';

const STATUS_LABEL: Record<string, string> = {
  collecting: 'Collecting',
  provisional: 'Provisional',
  active: 'Active',
  stale: 'Needs refresh',
  disabled: 'Off',
};

export function IntelligenceSettings({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (s: Settings) => void;
}) {
  const flags = resolveFlags(settings.intelligence);
  const [profiles, setProfiles] = useState<PersonalBaselineProfile[]>([]);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const reload = () =>
    listBaselines()
      .then(setProfiles)
      .catch(() => setProfiles([]));
  useEffect(() => {
    void reload();
  }, []);

  const setFlag = (k: keyof SajagFeatureFlags, v: boolean) =>
    onChange({ ...settings, intelligence: { ...flags, [k]: v } });

  const addProfile = async () => {
    const label = `Driver ${profiles.length + 1}`;
    const p = createProfile(label, uuid(), new Date());
    await saveBaseline(p);
    await reload();
    onChange({ ...settings, activeBaselineProfileId: p.profileId });
  };

  const remove = async (id: string) => {
    await deleteBaseline(id);
    setConfirmDelete(null);
    await reload();
    if (settings.activeBaselineProfileId === id) onChange({ ...settings, activeBaselineProfileId: null });
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-slate-400">
        Beta features, all off by default. They only add explanations and early, gentle prompts. The existing
        alarms, microsleep and look-away safety rules and SOS work exactly the same with them on or off. Their
        thresholds are starting values that have not yet been validated on real drives.
      </p>

      <Toggle
        label="Personal baseline"
        hint="Learns your usual eye openness, blink length, head movement and braking style on this phone, so the trip summary can say what was different from your usual pattern. Never changes when an alarm fires."
        checked={flags.personalizedBaseline}
        onChange={(v) => setFlag('personalizedBaseline', v)}
      />
      {flags.personalizedBaseline && (
        <div className="rounded-lg bg-slate-900/60 p-3 text-xs text-slate-300">
          <p className="mb-2">
            Stays on this phone only: no face images, no face recognition, nothing uploaded. Learns only from
            clear, calm moments of your own trips (not replays, not after the phone is remounted). It needs
            about 5 trips before it compares anything. Each person who drives with this phone should pick
            their own profile.
          </p>
          {profiles.length === 0 && (
            <p className="mb-2 text-amber-300">No profile yet: create one to opt in.</p>
          )}
          <ul className="mb-2 flex flex-col gap-1">
            {profiles.map((p) => {
              const st = computeStatus(p, new Date());
              const active = settings.activeBaselineProfileId === p.profileId;
              return (
                <li key={p.profileId} className="flex items-center justify-between gap-2">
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
                      <button
                        className="rounded bg-red-700 px-2 py-1"
                        onClick={() => void remove(p.profileId)}
                      >
                        Delete
                      </button>
                      <button
                        className="rounded bg-slate-700 px-2 py-1"
                        onClick={() => setConfirmDelete(null)}
                      >
                        Keep
                      </button>
                    </span>
                  ) : (
                    <button
                      className="rounded bg-slate-700 px-2 py-1"
                      onClick={() => setConfirmDelete(p.profileId)}
                    >
                      Reset
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          <button className="rounded bg-slate-700 px-3 py-1" onClick={() => void addProfile()}>
            + New driver profile (opt in)
          </button>
        </div>
      )}

      <Toggle
        label="Fatigue trend"
        hint="Compares the last 5 minutes with the 10 minutes before. If several fatigue signs keep rising, a calm voice suggests a break. Needs about 10 minutes of driving with your face in view. It cannot raise the alarm or SOS."
        checked={flags.fatigueTrendPrediction}
        onChange={(v) => setFlag('fatigueTrendPrediction', v)}
      />
      <Toggle
        label="Context explanations"
        hint="Shows why the risk score was adjusted (night, long continuous drive) and what is known about the road, speed limit and light. The night and long-trip factors are the same as before and are applied once. Weather is not used."
        checked={flags.contextAwareRisk}
        onChange={(v) => setFlag('contextAwareRisk', v)}
      />
      <Toggle
        label="Adaptive alert delivery"
        hint="Lets you choose how soft (level 1) prompts reach you, with a vibration fallback when sound is unavailable. Alarms, rest prompts and SOS are always loud and cannot be changed."
        checked={flags.adaptiveAlertDelivery}
        onChange={(v) => setFlag('adaptiveAlertDelivery', v)}
      />
      {flags.adaptiveAlertDelivery && (
        <div className="flex flex-col gap-2 rounded-lg bg-slate-900/60 p-3 text-xs">
          <Toggle
            label="Speak soft prompts"
            hint="Off: a beep (and vibration if on) instead of the voice for level 1."
            checked={settings.l1Voice !== false}
            onChange={(v) => onChange({ ...settings, l1Voice: v })}
          />
          <Toggle
            label="Vibrate on soft prompts"
            hint="Adds a short vibration to level 1 prompts, where the phone supports it."
            checked={!!settings.l1Haptic}
            onChange={(v) => onChange({ ...settings, l1Haptic: v })}
          />
          <p className="text-slate-400">
            Cannot be turned off: the wake-up alarm, the take-a-break alert, the SOS countdown and the
            microsleep / look-away safety alarms.
          </p>
        </div>
      )}
    </div>
  );
}

function Toggle(props: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3">
      <span>
        {props.label}
        <span className="block text-xs text-slate-400">{props.hint}</span>
      </span>
      <input
        type="checkbox"
        className="h-5 w-5 shrink-0"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </label>
  );
}
