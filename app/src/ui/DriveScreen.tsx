/**
 * Drive screen: calibration progress, then the live risk gauge, reasons, speed vs limit and a
 * large I'M OK button (≥ 25% of the screen height). Full-screen red at L2+, SOS countdown at L4.
 */
import { useEffect, useRef, useState } from 'react';
import { DriveSession, type SessionView } from '../engine/DriveSession';
import { download } from '../sources/SessionRecorder';
import { EVENT_LABELS } from '../config/i18n';
import { NO_FACE_WARN_MOVING_MS } from '../config/thresholds';
import { currentSleep, type Settings } from '../sync/db';
import type { SignalSource } from '../sources/SampleBus';
import type { ReplaySource } from '../sources/ReplaySource';
import type { TripSummary } from '../types';
import { Gauge } from './Gauge';
import { sendSos, syncNow, uploadProfile } from '../sync/cloud';
import type { TrendView } from '../fusion/tiredness';

const LEVEL_UI = [
  { label: 'Monitoring', bg: 'bg-slate-900', ring: '#22c55e' },
  { label: 'Stay alert', bg: 'bg-amber-950', ring: '#f59e0b' },
  { label: 'WAKE UP', bg: 'bg-red-700', ring: '#ef4444' },
  { label: 'TAKE A BREAK', bg: 'bg-red-800', ring: '#ef4444' },
  { label: 'SOS', bg: 'bg-red-900', ring: '#ef4444' },
];

export function DriveScreen({
  source,
  settings,
  onEnd,
}: {
  source: SignalSource;
  settings: Settings;
  onEnd: (s: TripSummary | null, report?: unknown) => void;
}) {
  const [view, setView] = useState<SessionView | null>(null);
  const [now, setNow] = useState(performance.now());
  const [rate, setRate] = useState(1);
  const [sosNotified, setSosNotified] = useState<number | null | 'sending'>(null);
  const session = useRef<DriveSession | null>(null);
  const previewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const s = new DriveSession({
      source,
      language: settings.language,
      onView: setView,
      onSos: (state, tripId, pos) => {
        // Replays alert real contacts only when the demo switch is on (finale: SOS on the dashboard).
        if (source.kind === 'replay' && !settings.allowReplaySos) return;
        setSosNotified('sending');
        void sendSos(settings, tripId, state, pos).then(setSosNotified);
      },
      onTripEnd: () => syncNow(),
      eyeModel: settings.eyeModel !== false,
      drivingModel: settings.drivingModel !== false,
      sleep: currentSleep(settings),
      // Only numbers (baselines, rates, risky hours) go to the cloud; best effort.
      onProfile: (p) => void uploadProfile(settings, p),
    });
    session.current = s;
    void s.start();
    const tick = setInterval(() => setNow(performance.now()), 250);
    return () => {
      clearInterval(tick);
      if (s.view.phase !== 'ended') void s.end();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, settings.language]);

  // Show the camera / replay video as a small preview (mirrored for the live selfie view).
  useEffect(() => {
    const el = previewRef.current;
    const v = source.video;
    if (!el || !v) return;
    v.className = `h-full w-full object-cover ${source.kind === 'live' ? '-scale-x-100' : ''}`;
    el.appendChild(v);
    return () => {
      if (v.parentElement === el) el.removeChild(v);
    };
  }, [source, view?.phase]);

  useEffect(() => {
    if (source.kind === 'replay') (source as ReplaySource).onEnded = () => void end();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const end = async () => {
    const s = session.current;
    if (!s) return;
    if (s.recorder.active) await toggleRecording();
    const summary = await s.end();
    onEnd(summary, source.kind === 'replay' ? s.report : undefined);
  };

  const toggleRecording = async () => {
    const s = session.current;
    if (!s) return;
    if (!s.recorder.active) return s.startRecording();
    const rec = await s.stopRecording();
    if (!rec) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const ext = rec.video.type.includes('mp4') ? 'mp4' : 'webm';
    download(`sajag_${stamp}_face.${ext}`, rec.video);
    download(`sajag_${stamp}_sensors.jsonl`, rec.sensorsJsonl, 'application/x-ndjson');
    download(`sajag_${stamp}_meta.json`, JSON.stringify(rec.meta, null, 2), 'application/json');
  };

  if (!view || view.phase === 'loading') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-emerald-400 border-t-transparent" />
        <p>Starting camera and loading the face model…</p>
      </div>
    );
  }

  if (view.phase === 'error') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
        <p className="text-lg text-red-300">Could not start: {view.error}</p>
        <p className="text-sm text-slate-400">Allow camera and location access, and open Sajag over HTTPS.</p>
        <button className="rounded-xl bg-slate-700 px-6 py-3" onClick={() => onEnd(null)}>
          Back
        </button>
      </div>
    );
  }

  const snap = view.snapshot;
  const level = snap?.level ?? 0;
  const ui = LEVEL_UI[level];
  const countdown =
    snap?.countdownEndsAt != null ? Math.max(0, Math.ceil((snap.countdownEndsAt - snap.t) / 1000)) : null;
  const debug = settings.showDebug;
  const sosPos = snap?.position;
  const mapLink =
    sosPos?.lat != null && sosPos.lon != null
      ? ` Location: https://maps.google.com/?q=${sosPos.lat.toFixed(5)},${sosPos.lon.toFixed(5)}`
      : '';
  const sosBody = view.sos
    ? encodeURIComponent(
        `SAJAG SOS: ${settings.driverName || 'The driver'} may be drowsy or in danger (risk ${Math.round(view.sos.risk)}). Please call them now.${mapLink}`,
      )
    : '';
  const family = settings.emergencyContact?.trim();
  const service = settings.emergencyService?.trim();
  const smsHref = view.sos && family ? `sms:${family}?body=${sosBody}` : null;
  const serviceSmsHref = view.sos && service ? `sms:${service}?body=${sosBody}` : null;
  void now;

  return (
    <div className={`flex h-full flex-col ${ui.bg} transition-colors`}>
      {/* Top bar */}
      <div className="flex items-center justify-between gap-2 p-3 text-xs">
        <div className="flex items-center gap-2">
          <span className="rounded bg-slate-700 px-2 py-1" title="Rules only: ML models not loaded yet">
            {snap?.mode === 'full' ? 'AI mode' : 'Basic mode'}
          </span>
          {source.kind === 'replay' && <span className="rounded bg-indigo-700 px-2 py-1">REPLAY</span>}
          {settings.simulatedSpeedKmh != null && source.kind === 'live' && (
            <span className="rounded bg-fuchsia-700 px-2 py-1">
              SIMULATED {settings.simulatedSpeedKmh} km/h
            </span>
          )}
          {view.recording && <span className="animate-pulse rounded bg-red-600 px-2 py-1">● REC</span>}
        </div>
        <span className="text-slate-300">{view.fps.toFixed(0)} fps</span>
      </div>

      {view.phase === 'calibrating' ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <div ref={previewRef} className="h-48 w-36 overflow-hidden rounded-xl bg-black" />
          <h2 className="text-2xl font-bold">Calibrating…</h2>
          <p className="text-slate-300">Car still, look at the road ahead for 10 seconds.</p>
          <div className="h-3 w-64 overflow-hidden rounded-full bg-slate-700">
            <div
              className="h-full bg-emerald-400 transition-all"
              style={{ width: `${view.calibProgress * 100}%` }}
            />
          </div>
          <p className="text-sm text-slate-400">
            {view.face?.faceFound ? 'Face found' : 'Looking for your face…'}
          </p>
          {view.calibHint && <p className="rounded bg-amber-900/60 p-2 text-amber-200">{view.calibHint}</p>}
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center gap-3 overflow-hidden px-4">
          <div className="relative">
            <Gauge value={snap?.risk ?? 0} color={ui.ring} label={ui.label} />
            <div
              ref={previewRef}
              className="absolute -right-16 top-0 h-24 w-16 overflow-hidden rounded-lg bg-black opacity-80"
            />
          </div>
          {(snap?.noFaceMs ?? 0) >= NO_FACE_WARN_MOVING_MS && (
            <div className="w-full rounded-xl bg-amber-500/90 px-4 py-2 text-center font-semibold text-slate-900">
              Can&apos;t see your face. Look at the road and check the camera.
            </div>
          )}
          {countdown != null && (
            <div className="rounded-xl bg-black/40 px-4 py-2 text-center text-xl font-bold">
              Alerting your family in {countdown} s
            </div>
          )}
          {view.sos && (
            <div className="w-full rounded-xl bg-black/40 p-3 text-center">
              <p className="font-bold">SOS triggered</p>
              {source.kind === 'replay' && !settings.allowReplaySos && (
                <p className="text-sm">Replay: no real alert was sent.</p>
              )}
              {typeof sosNotified === 'number' && (
                <p className="text-sm">Sent to {sosNotified} linked contact(s).</p>
              )}
              {sosNotified === 'sending' && <p className="text-sm">Sending to your family / fleet…</p>}
              <div className="mt-2 flex flex-wrap justify-center gap-2">
                {smsHref && (
                  <a className="rounded-lg bg-white px-4 py-2 font-semibold text-red-700" href={smsHref}>
                    Text family
                  </a>
                )}
                {serviceSmsHref && (
                  <a
                    className="rounded-lg bg-white px-4 py-2 font-semibold text-red-700"
                    href={serviceSmsHref}
                  >
                    Text emergency service
                  </a>
                )}
                {service && (
                  <a
                    className="rounded-lg bg-amber-300 px-4 py-2 font-semibold text-slate-900"
                    href={`tel:${service}`}
                  >
                    Call emergency service
                  </a>
                )}
              </div>
              {!smsHref && !service && (
                <p className="text-sm">Add an emergency contact in settings to send an SOS text.</p>
              )}
            </div>
          )}
          <div className="grid w-full grid-cols-2 gap-2 text-sm">
            <Bar label="Fatigue" value={snap?.fatigue ?? 0} />
            <Bar label="Driving" value={snap?.driving ?? 0} />
          </div>
          {snap && <Tiredness trend={snap.tiredness} />}
          <div className="flex w-full items-center justify-between rounded-xl bg-black/30 p-3">
            <div>
              <div className="text-3xl font-bold">
                {snap?.speedKmh != null ? Math.round(snap.speedKmh) : '--'}
              </div>
              <div className="text-xs text-slate-400">km/h</div>
            </div>
            <div className="text-right">
              <div className="text-xl font-semibold">{snap?.limitKmh ?? '--'}</div>
              <div className="text-xs text-slate-400">
                limit{snap?.limitAdvisory ? ' (advisory)' : ' (OSM)'}
              </div>
            </div>
          </div>
          <div className="flex min-h-8 w-full flex-wrap gap-2">
            {(snap?.reasons ?? []).map((r) => (
              <span key={r} className="rounded-full bg-black/40 px-3 py-1 text-sm">
                {EVENT_LABELS[r] ?? r}
              </span>
            ))}
          </div>
          {!view.motionSeen && source.kind === 'live' && (
            <p className="text-xs text-amber-300">No motion sensor data yet: driving events are off.</p>
          )}
          {view.calibWarnings.map((w) => (
            <p key={w} className="text-xs text-amber-300">
              {w}
            </p>
          ))}
          {debug && <DebugPanel view={view} />}
        </div>
      )}

      {/* I'M OK: ≥ 25% of screen height, always reachable */}
      <button
        className={`mx-3 rounded-3xl text-4xl font-black tracking-wide ${
          level >= 2 ? 'bg-white text-red-700' : 'bg-emerald-500 text-slate-900'
        }`}
        style={{ minHeight: '26vh' }}
        onClick={() => session.current?.imOk()}
      >
        I&apos;M OK
      </button>

      <div className="flex items-center justify-between gap-2 p-3 text-sm">
        <button className="rounded-lg bg-slate-700 px-4 py-2" onClick={end}>
          End trip
        </button>
        {source.kind === 'live' && view.phase === 'driving' && (
          <button className="rounded-lg bg-slate-700 px-4 py-2" onClick={toggleRecording}>
            {view.recording ? 'Stop recording' : 'Record session'}
          </button>
        )}
        {source.kind === 'replay' && (
          <div className="flex gap-1">
            {[1, 2, 4].map((r) => (
              <button
                key={r}
                className={`rounded px-3 py-2 ${rate === r ? 'bg-indigo-500' : 'bg-slate-700'}`}
                onClick={() => {
                  setRate(r);
                  (source as ReplaySource).setRate(r);
                }}
              >
                {r}×
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Bar({ label, value }: { label: string; value: number }) {
  const color = value >= 60 ? 'bg-red-500' : value >= 40 ? 'bg-amber-400' : 'bg-emerald-400';
  return (
    <div className="rounded-lg bg-black/30 p-2">
      <div className="flex justify-between">
        <span>{label}</span>
        <span>{Math.round(value)}</span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-700">
        <div className={`h-full ${color}`} style={{ width: `${Math.min(100, value)}%` }} />
      </div>
    </div>
  );
}

const TREND_UI = {
  fresh: { text: 'Fresh', cls: 'bg-emerald-500/20 text-emerald-200' },
  tiring: { text: 'Getting tired', cls: 'bg-amber-500/30 text-amber-100' },
  tired: { text: 'Tired: take a break', cls: 'bg-red-500/40 text-red-50' },
};

/** Slow layer: how tired the driver is getting over the trip, and when the next break is due. */
function Tiredness({ trend }: { trend: TrendView }) {
  const ui = TREND_UI[trend.label];
  return (
    <div className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-sm ${ui.cls}`}>
      <span className="font-semibold">
        {ui.text} <span className="font-normal opacity-80">({Math.round(trend.value)})</span>
      </span>
      <span className="text-xs opacity-90">
        Driving {Math.round(trend.sinceBreakMin)} min ·{' '}
        {trend.nextBreakMin <= 0 ? 'break due now' : `break in ${Math.round(trend.nextBreakMin)} min`}
      </span>
    </div>
  );
}

function DebugPanel({ view }: { view: SessionView }) {
  const f = view.face;
  const s = view.snapshot;
  const n = (x: number | undefined, d = 2) => (x == null ? '--' : x.toFixed(d));
  return (
    <div className="grid w-full grid-cols-3 gap-1 rounded-lg bg-black/50 p-2 font-mono text-[11px]">
      <span>EAR {n(f?.ear, 3)}</span>
      <span>MAR {n(f?.mar, 3)}</span>
      <span>PERCLOS {n((s?.perclos ?? 0) * 100, 0)}%</span>
      <span>yaw {n(f?.yawDeg, 0)}°</span>
      <span>pitch {n(f?.pitchDeg, 0)}°</span>
      <span>roll {n(f?.rollDeg, 0)}°</span>
      <span>fwd {n(s?.vehicle.fwdG)}g</span>
      <span>lat {n(s?.vehicle.latG)}g</span>
      <span>up {n(s?.vehicle.upG)}g</span>
      <span>agree {s?.agree ? 'yes' : 'no'}</span>
      <span>axis {s?.forwardLearned ? 'learned' : 'default'}</span>
      <span>{n(s?.distanceKm)} km</span>
      <span>p_closed {n(f?.pEyesClosed ?? undefined)}</span>
      <span className="col-span-2">
        eye AI {view.eyeModel.status}
        {view.eyeModel.threshold != null ? ` ≥${view.eyeModel.threshold.toFixed(2)}` : ' (rules only)'}
        {view.eyeModel.latencyMs ? ` ${view.eyeModel.latencyMs} ms` : ''}
      </span>
      <span className="col-span-3">
        driving AI {view.drivingModel.status}
        {view.drivingModel.latencyMs ? ` ${view.drivingModel.latencyMs} ms` : ''} · windows{' '}
        {s?.drivingModel.windows ?? 0} · confirmed {s?.drivingModel.confirmed ?? 0} · AI-only{' '}
        {s?.drivingModel.modelOnly ?? 0}
      </span>
      {s && (
        <span className="col-span-3">
          tiredness {Math.round(s.tiredness.value)} = signs {Math.round(s.tiredness.parts.signs)} + break{' '}
          {Math.round(s.tiredness.parts.breakTime)} + clock {s.tiredness.parts.clock} + sleep{' '}
          {s.tiredness.parts.sleep} + PERCLOS {Math.round(s.tiredness.parts.perclos)}
        </span>
      )}
    </div>
  );
}
