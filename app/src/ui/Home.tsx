/** Home: start a drive, replay, driver profiles and settings (layout from Patil's screenshot, 12 Dec 2026). */
import { useEffect, useState } from 'react';
import { primeAudio } from '../alerts/AlertManager';
import { requestMotionPermission, LiveSource } from '../sources/LiveSource';
import { TrueDepthSource } from '../sources/TrueDepthSource';
import { trueDepthSupport, type TrueDepthSupport } from '../native/trueDepth';
import type { Settings } from '../sync/db';
import type { SignalSource } from '../sources/SampleBus';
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
}) {
  const { settings } = props;
  const [msg, setMsg] = useState<string | null>(null);
  const [td, setTd] = useState<TrueDepthSupport | null>(null);
  const useTrueDepth = settings.faceSensor === 'truedepth' && !!td?.supported;

  useEffect(() => {
    void trueDepthSupport().then(setTd);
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
    const opts = { simulatedSpeedKmh: settings.simulatedSpeedKmh };
    props.onStart(
      useTrueDepth
        ? new TrueDepthSource({ ...opts, nightCamera: settings.tdNightCamera ?? 'auto' })
        : new LiveSource(opts),
      driver,
    );
  };

  return (
    <div className="flex min-h-full flex-col bg-gradient-to-b from-[#061027] via-[#1450d8] via-55% to-[#eef4ff]">
      <nav className="border-b border-white/10">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4">
          <div className="flex items-center gap-2">
            <Logo />
            <span className="text-xl font-bold">Sajag</span>
          </div>
          <div className="flex items-center gap-4 text-sm">
            <button className="text-sky-200 hover:text-white" onClick={props.onProfiles}>
              Driver profiles
            </button>
            <span className="text-slate-200">{settings.driverName || 'Driver'}</span>
          </div>
        </div>
      </nav>

      <section className="mx-auto flex w-full max-w-3xl flex-col items-center px-5 pb-12 pt-14 text-center sm:pt-20">
        <h1 className="whitespace-nowrap text-[1.75rem] font-light tracking-tighter sm:text-6xl">
          Your AI co-driver.
        </h1>
        <p className="mt-5 max-w-lg text-sm text-blue-100 sm:text-base">
          Mount your phone upright with your face in view. Start while parked for a 10-second calibration.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <button
            className="rounded-lg bg-white px-6 py-3 font-bold text-[#0b1640] shadow-lg active:scale-[0.98]"
            onClick={start}
          >
            Start drive
          </button>
          <button
            className="rounded-lg border border-blue-300/50 bg-[#0b2363]/80 px-6 py-3 font-bold"
            onClick={props.onReplay}
          >
            Replay a session
          </button>
        </div>
      </section>

      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-5 pb-6">
        {useTrueDepth && (
          <p className="text-center text-xs text-blue-100">
            Face sensor: iPhone TrueDepth (beta). Calibration adds two short steps: eyes closed, then mouth
            wide open. In a dark cabin, turn on Face light before calibrating.
          </p>
        )}
        {msg && <p className="rounded-lg bg-amber-900/50 p-3 text-sm text-amber-200">{msg}</p>}

        <details className="rounded-2xl border border-white/10 bg-[#0b1a33] p-5 text-sm shadow-xl">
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
                  className="rounded bg-white/10 p-2"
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
                  className="rounded bg-white/10 p-2"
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
                    Adaptive weighs each eye and adjusts to dim light. Simple is the previous version. Both
                    run and are saved in the night-test log; this picks which one raises alerts.
                  </span>
                </span>
                <select
                  className="rounded bg-white/10 p-2"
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
      </div>
      <p className="mt-auto pb-4 text-center text-xs text-slate-500">Build {BUILD}</p>
    </div>
  );
}

/** Sajag mark: an eye in a ring, as in the screenshot's top bar. */
function Logo() {
  return (
    <svg viewBox="0 0 24 24" className="h-7 w-7" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="none" stroke="#5ee0f5" strokeWidth="2" />
      <path
        d="M5.5 12c1.8-2.6 4-3.9 6.5-3.9s4.7 1.3 6.5 3.9c-1.8 2.6-4 3.9-6.5 3.9S7.3 14.6 5.5 12z"
        fill="#5ee0f5"
      />
      <circle cx="12" cy="12" r="1.8" fill="#061027" />
    </svg>
  );
}
