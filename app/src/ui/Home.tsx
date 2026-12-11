/** Home: start a drive, open replay mode, settings and recent trips. */
import { useEffect, useState } from 'react';
import { primeAudio } from '../alerts/AlertManager';
import { requestMotionPermission, LiveSource } from '../sources/LiveSource';
import { TrueDepthSource } from '../sources/TrueDepthSource';
import { trueDepthSupport, type TrueDepthSupport } from '../native/trueDepth';
import { listTrips, type Settings } from '../sync/db';
import type { SignalSource } from '../sources/SampleBus';
import type { TripSummary } from '../types';
import { CloudSettings } from './CloudSettings';

/** Commit of this build (set by the deploy's build command), shown so testers can tell builds apart. */
const BUILD: string = import.meta.env.VITE_BUILD || 'dev';

export function Home(props: {
  settings: Settings;
  onSettings: (s: Settings) => void;
  onStart: (source: SignalSource) => void;
  onReplay: () => void;
  onEditConsent: () => void;
  onOpenTrip: (t: TripSummary) => void;
}) {
  const { settings } = props;
  const [trips, setTrips] = useState<TripSummary[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [td, setTd] = useState<TrueDepthSupport | null>(null);
  const useTrueDepth = settings.faceSensor === 'truedepth' && !!td?.supported;

  useEffect(() => {
    void trueDepthSupport().then(setTd);
  }, []);

  useEffect(() => {
    listTrips()
      .then(setTrips)
      .catch(() => undefined);
  }, []);

  const start = async () => {
    // Must run inside the tap handler: audio unlock and iOS motion permission need a user gesture.
    primeAudio();
    const motionOk = await requestMotionPermission();
    if (!motionOk) setMsg('Motion sensors were not allowed. Driving events will not be detected.');
    if (!window.isSecureContext) {
      setMsg('Sajag needs HTTPS for the camera and sensors. Open it from an https:// address.');
      return;
    }
    const opts = { simulatedSpeedKmh: settings.simulatedSpeedKmh };
    props.onStart(
      useTrueDepth
        ? new TrueDepthSource({ ...opts, nightCamera: settings.tdNightCamera ?? 'auto' })
        : new LiveSource(opts),
    );
  };

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col gap-4 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-3xl font-bold text-emerald-400">Sajag</h1>
        <span className="text-sm text-slate-400">{settings.driverName || 'Driver'}</span>
      </header>

      <div className="rounded-xl bg-slate-800 p-4 text-sm text-slate-300">
        Mount the phone upright on the dashboard, screen facing you, with your face in view. Sajag calibrates
        for 10 seconds while the car is still, then starts watching.
      </div>

      <button className="rounded-2xl bg-emerald-500 p-6 text-2xl font-bold text-slate-900" onClick={start}>
        Start drive
      </button>
      {useTrueDepth && (
        <p className="text-center text-xs text-slate-400">
          Face sensor: iPhone TrueDepth (beta). Calibration adds two short steps: eyes closed, then mouth wide
          open. In a dark cabin, turn on Face light before calibrating.
        </p>
      )}
      <button className="rounded-xl bg-slate-700 p-4 text-lg" onClick={props.onReplay}>
        Replay a recorded session
      </button>
      {msg && <p className="rounded-lg bg-amber-900/50 p-3 text-sm text-amber-200">{msg}</p>}

      <details className="rounded-xl bg-slate-800 p-4 text-sm">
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
              className="rounded bg-slate-700 p-2"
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
          {td?.supported && (
            <label className="flex items-center justify-between gap-3">
              <span>
                Face sensor
                <span className="block text-xs text-slate-400">
                  iPhone TrueDepth uses Apple's face tracking (numbers only, no images). It still needs some
                  light: test it at night before relying on it.
                </span>
              </span>
              <select
                className="rounded bg-slate-700 p-2"
                value={settings.faceSensor ?? 'camera'}
                onChange={(e) =>
                  props.onSettings({ ...settings, faceSensor: e.target.value as 'camera' | 'truedepth' })
                }
              >
                <option value="camera">Camera</option>
                <option value="truedepth">iPhone TrueDepth</option>
              </select>
            </label>
          )}
          {useTrueDepth && (
            <label className="flex items-center justify-between gap-3">
              <span>
                Night camera
                <span className="block text-xs text-slate-400">
                  Slower video so each frame gathers more light, plus HDR where the iPhone offers it. Auto
                  turns it on at the start of a trip when the camera is already at its longest exposure.
                </span>
              </span>
              <select
                className="rounded bg-slate-700 p-2"
                value={settings.tdNightCamera ?? 'auto'}
                onChange={(e) =>
                  props.onSettings({ ...settings, tdNightCamera: e.target.value as 'auto' | 'on' | 'off' })
                }
              >
                <option value="auto">Auto</option>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </label>
          )}
          {useTrueDepth && (
            <label className="flex items-center justify-between gap-3">
              <span>
                Eye logic
                <span className="block text-xs text-slate-400">
                  Adaptive weighs each eye and adjusts to dim light. Simple is the previous version. Both run
                  and are saved in the night-test log; this picks which one raises alerts.
                </span>
              </span>
              <select
                className="rounded bg-slate-700 p-2"
                value={settings.tdEyeLogic ?? 'adaptive'}
                onChange={(e) =>
                  props.onSettings({ ...settings, tdEyeLogic: e.target.value as 'adaptive' | 'simple' })
                }
              >
                <option value="adaptive">Adaptive</option>
                <option value="simple">Simple</option>
              </select>
            </label>
          )}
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
            <div className="mb-2 font-semibold">Sajag cloud (family / fleet)</div>
            <CloudSettings settings={settings} onChange={props.onSettings} />
          </div>
          <button className="rounded bg-slate-700 p-2" onClick={props.onEditConsent}>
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
                className="flex w-full justify-between rounded-lg bg-slate-800 p-3 text-left"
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
