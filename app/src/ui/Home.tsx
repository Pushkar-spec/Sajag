/** Home: start a drive, open replay mode, settings and recent trips. */
import { useEffect, useState } from 'react';
import { primeAudio } from '../alerts/AlertManager';
import { requestMotionPermission, LiveSource } from '../sources/LiveSource';
import { listTrips, type Settings } from '../sync/db';
import type { SignalSource } from '../sources/SampleBus';
import type { TripSummary } from '../types';
import { CloudSettings } from './CloudSettings';
import { DriverProfiles } from './DriverProfiles';
import { LearningTimes } from './LearningTimes';

/** Who is driving: recognised during calibration from face proportions (see faceSignature.ts). */
export interface DriverChoice {
  baselineProfileId: string | null;
  driverConfirmed: boolean;
}

/** Commit of this build (set by the deploy's build command), shown so testers can tell builds apart. */
const BUILD: string = import.meta.env.VITE_BUILD || 'dev';

export function Home(props: {
  settings: Settings;
  onSettings: (s: Settings) => void;
  onStart: (source: SignalSource, driver: DriverChoice) => void;
  onReplay: () => void;
  onProfiles: () => void;
  onEditConsent: () => void;
  onOpenTrip: (t: TripSummary) => void;
}) {
  const { settings } = props;
  const [trips, setTrips] = useState<TripSummary[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    listTrips()
      .then(setTrips)
      .catch(() => undefined);
  }, []);

  /** Start tap. Who is driving is recognised during calibration (face proportions). */
  const start = () => {
    // Inside the tap, before any await: audio unlock and iOS motion permission need the gesture
    // (after an await, iOS Safari no longer counts it as a tap, and alarms stay silent).
    primeAudio();
    return begin(
      { baselineProfileId: settings.activeBaselineProfileId ?? null, driverConfirmed: false },
      requestMotionPermission(),
    );
  };

  /** `motion`: the permission request already started in the Start tap. */
  const begin = async (driver: DriverChoice, motion: Promise<boolean>) => {
    const motionOk = await motion;
    if (!motionOk) setMsg('Motion sensors were not allowed. Driving events will not be detected.');
    if (!window.isSecureContext) {
      setMsg('Sajag needs HTTPS for the camera and sensors. Open it from an https:// address.');
      return;
    }
    props.onStart(new LiveSource({ simulatedSpeedKmh: settings.simulatedSpeedKmh }), driver);
  };

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col gap-4 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight text-white">
          Sajag<span className="text-cyan-300">.</span>
        </h1>
        <span className="btn-ghost rounded-full px-3 py-1 text-sm text-slate-200">
          {settings.driverName || 'Driver'}
        </span>
      </header>

      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#0b1640] via-[#123a9c] to-[#3b82f6] p-6 shadow-[0_20px_50px_-20px_rgba(59,130,246,0.6)]">
        <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-cyan-300/20 blur-3xl" />
        <h2 className="text-3xl font-bold leading-tight text-white">
          Stay awake.
          <br />
          <span className="text-cyan-200">Arrive safe.</span>
        </h2>
        <p className="mt-3 text-sm text-blue-100/80">
          Mount the phone upright on the dashboard, screen facing you, with your face in view. Sajag
          calibrates for 10 seconds while the car is still, then starts watching.
        </p>
        <button
          className="mt-5 w-full rounded-full bg-white py-4 text-xl font-bold text-[#0b1640] shadow-lg active:scale-[0.98]"
          onClick={start}
        >
          Start drive
        </button>
      </section>

      <div className="grid grid-cols-2 gap-3">
        <button className="btn-ghost rounded-2xl p-4 text-left" onClick={props.onProfiles}>
          <div className="font-semibold">Driver profiles</div>
          <div className="text-xs text-slate-400">Metrics and trends</div>
        </button>
        <button className="btn-ghost rounded-2xl p-4 text-left" onClick={props.onReplay}>
          <div className="font-semibold">Replay</div>
          <div className="text-xs text-slate-400">A recorded session</div>
        </button>
      </div>
      {msg && <p className="rounded-lg bg-amber-900/50 p-3 text-sm text-amber-200">{msg}</p>}

      <details className="glass rounded-2xl p-4 text-sm">
        <summary className="cursor-pointer font-semibold">Settings</summary>
        <div className="mt-3 flex flex-col gap-3">
          <label className="flex items-center justify-between gap-3">
            <span>
              Demo: simulate speed (parked demos only)
              <span className="block text-xs text-slate-400">
                Replaces GPS speed. Leave off for real drives.
              </span>
            </span>
            <select
              className="rounded bg-white/10 p-2"
              value={settings.simulatedSpeedKmh ?? ''}
              onChange={(e) =>
                props.onSettings({
                  ...settings,
                  simulatedSpeedKmh: e.target.value === '' ? null : Number(e.target.value),
                })
              }
            >
              <option value="">Off</option>
              <option value="0">0 km/h (parked)</option>
              <option value="30">30 km/h</option>
              <option value="50">50 km/h</option>
              <option value="80">80 km/h</option>
            </select>
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>
              AI eye check (beta)
              <span className="block text-xs text-slate-400">
                An on-phone model double-checks eye closures to cut false alarms. Off = rules only.
              </span>
            </span>
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={settings.eyeModel !== false}
              onChange={(e) => props.onSettings({ ...settings, eyeModel: e.target.checked })}
            />
          </label>
          <label className="flex items-center justify-between">
            Show debug values (EAR, MAR, head pose, g-force)
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={settings.showDebug}
              onChange={(e) => props.onSettings({ ...settings, showDebug: e.target.checked })}
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>
              Demo: let replays send a real SOS
              <span className="block text-xs text-slate-400">
                Shows the SOS on the dashboard during the pitch.
              </span>
            </span>
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={!!settings.allowReplaySos}
              onChange={(e) => props.onSettings({ ...settings, allowReplaySos: e.target.checked })}
            />
          </label>
          <div className="rounded-lg border border-slate-700 p-3">
            <div className="mb-2 font-semibold">Learning times</div>
            <LearningTimes settings={settings} onChange={props.onSettings} />
          </div>
          <div className="rounded-lg border border-slate-700 p-3">
            <div className="mb-2 font-semibold">Drivers on this phone</div>
            <DriverProfiles settings={settings} onChange={props.onSettings} />
          </div>
          <div className="rounded-lg border border-slate-700 p-3">
            <div className="mb-2 font-semibold">Sajag cloud (family / fleet)</div>
            <CloudSettings settings={settings} onChange={props.onSettings} />
          </div>
          <button className="btn-ghost rounded-xl p-2" onClick={props.onEditConsent}>
            Language, contact and consent
          </button>
        </div>
      </details>

      <section>
        <h2 className="mb-2 font-semibold">Recent trips</h2>
        {trips.length === 0 && <p className="text-sm text-slate-400">No trips yet.</p>}
        <ul className="flex flex-col gap-2">
          {trips.slice(0, 10).map((t) => (
            <li key={t.tripId}>
              <button
                className="flex w-full justify-between glass rounded-xl p-3 text-left"
                onClick={() => props.onOpenTrip(t)}
              >
                <span>
                  {new Date(t.startedAt).toLocaleString()}
                  <span className="block text-xs text-slate-400">
                    {t.distanceKm.toFixed(1)} km · {Math.round(t.durationMin)} min
                  </span>
                </span>
                <span className="text-xl font-bold">{t.safetyScore}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <p className="mt-auto text-center text-xs text-slate-500">Build {BUILD}</p>
    </div>
  );
}
