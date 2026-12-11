/**
 * Drive screen: calibration progress, then the live risk gauge, reasons, speed vs limit and a
 * large I'M OK button (≥ 25% of the screen height). Full-screen red at L2+, SOS countdown at L4.
 */
import { useEffect, useRef, useState } from 'react';
import { DriveSession, type SessionView } from '../engine/DriveSession';
import { download } from '../sources/SessionRecorder';
import { EVENT_LABELS } from '../config/i18n';
import { NO_FACE_WARN_MOVING_MS, TD_FACE_LIGHT_RING_VW } from '../config/thresholds';
import type { Settings } from '../sync/db';
import type { SignalSource } from '../sources/SampleBus';
import type { ReplaySource } from '../sources/ReplaySource';
import type { TripSummary } from '../types';
import { Gauge } from './Gauge';
import { FaceMonitor } from './FaceMonitor';
import { sendSos, syncNow } from '../sync/cloud';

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
  const [logMsg, setLogMsg] = useState<string | null>(null);
  const trueDepth = source.face === 'truedepth';
  // Face monitor card: open by default on TrueDepth trips, one tap away on camera trips.
  const [monitor, setMonitor] = useState(trueDepth);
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
      tdEyeLogic: settings.tdEyeLogic ?? 'adaptive',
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
    if (s.view.trueDepth?.logging) await toggleTrueDepthLog();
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

  const toggleTrueDepthLog = async () => {
    const s = session.current;
    if (!s) return;
    if (!s.view.trueDepth?.logging) {
      setLogMsg(null);
      return s.startTrueDepthLog();
    }
    try {
      const path = await s.stopTrueDepthLog();
      if (path) setLogMsg(`Log saved in Files › On My iPhone › Sajag (${path.split('/').pop()}).`);
    } catch (e) {
      setLogMsg(`Could not save the log: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  if (!view || view.phase === 'loading') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-emerald-400 border-t-transparent" />
        <p>
          {trueDepth
            ? 'Starting iPhone TrueDepth face tracking…'
            : 'Starting camera and loading the face model…'}
        </p>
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
  // Face light (TrueDepth): a warm ring around the screen plus higher screen brightness, so the
  // screen lights the driver's face in a dark cabin. The UI stays inside the ring.
  const faceLight = trueDepth ? (view.trueDepth?.faceLight ?? 0) : 0;
  const ring = TD_FACE_LIGHT_RING_VW[faceLight] ?? 0;
  const faceLightButton = trueDepth && (
    <button
      className={`rounded-lg px-4 py-2 ${faceLight ? 'bg-amber-200 text-slate-900' : 'bg-slate-700'}`}
      onClick={() => void session.current?.setFaceLight((faceLight + 1) % TD_FACE_LIGHT_RING_VW.length)}
    >
      Face light: {FACE_LIGHT_LABELS[faceLight]}
    </button>
  );

  return (
    <div className="h-full" style={ring ? { padding: `${ring}vw`, background: FACE_LIGHT_COLOR } : undefined}>
      <div
        className={`flex h-full flex-col ${ui.bg} transition-colors ${ring ? 'overflow-hidden rounded-2xl' : ''}`}
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-2 p-3 text-xs">
          <div className="flex items-center gap-2">
            <span className="rounded bg-slate-700 px-2 py-1" title="Rules only: ML models not loaded yet">
              {snap?.mode === 'full' ? 'AI mode' : 'Basic mode'}
            </span>
            {source.kind === 'replay' && <span className="rounded bg-indigo-700 px-2 py-1">REPLAY</span>}
            {trueDepth && <span className="rounded bg-sky-700 px-2 py-1">TrueDepth</span>}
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
            {trueDepth ? (
              <div className="flex h-24 w-48 items-center justify-center rounded-xl bg-black text-sm text-slate-300">
                TrueDepth: {view.face?.faceFound ? 'face tracked' : 'no face'}
              </div>
            ) : (
              <div ref={previewRef} className="h-48 w-36 overflow-hidden rounded-xl bg-black" />
            )}
            <h2 className="text-2xl font-bold">Calibrating…</h2>
            <p className="text-slate-300">
              {view.calibStep === 'eyes_closed'
                ? 'Close your eyes until you hear the next instruction.'
                : view.calibStep === 'mouth_open'
                  ? 'Open your mouth wide, like a yawn, until you hear the next instruction.'
                  : 'Car still, look at the road ahead for 10 seconds.'}
            </p>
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
            {faceLightButton && (
              <div className="flex flex-col items-center gap-1 text-xs text-slate-400">
                {faceLightButton}
                <span>
                  Dark cabin? Turn the face light on before calibrating, and keep it on for the drive.
                </span>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center gap-3 overflow-hidden px-4">
            <div className="relative">
              <Gauge value={snap?.risk ?? 0} color={ui.ring} label={ui.label} />
              {!trueDepth && (
                <div
                  ref={previewRef}
                  className="absolute -right-16 top-0 h-24 w-16 overflow-hidden rounded-lg bg-black opacity-80"
                />
              )}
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
            <button
              className="self-start text-xs text-slate-400 underline"
              onClick={() => setMonitor((v) => !v)}
              aria-expanded={monitor}
            >
              {monitor ? 'Hide face monitor' : 'Show face monitor'}
            </button>
            {monitor && <FaceMonitor view={view} />}
            {view.trueDepth?.logging && (
              <div className="flex w-full flex-wrap gap-1 text-xs">
                {NIGHT_TEST_MARKS.map((m) => (
                  <button
                    key={m}
                    className="rounded bg-sky-800 px-2 py-1"
                    onClick={() => session.current?.markTrueDepthLog(m)}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
            {logMsg && <p className="text-xs text-sky-300">{logMsg}</p>}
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

        <div className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
          <button className="rounded-lg bg-slate-700 px-4 py-2" onClick={end}>
            End trip
          </button>
          {view.phase === 'driving' && faceLightButton}
          {trueDepth && view.phase === 'driving' && (
            <button className="rounded-lg bg-slate-700 px-4 py-2" onClick={toggleTrueDepthLog}>
              {view.trueDepth?.logging ? 'Save night-test log' : 'Night-test log'}
            </button>
          )}
          {source.kind === 'live' && !trueDepth && view.phase === 'driving' && (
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
    </div>
  );
}

/** Face light levels (TD_FACE_LIGHT_BRIGHTNESS / TD_FACE_LIGHT_RING_VW) and the ring colour. */
const FACE_LIGHT_LABELS = ['off', 'low', 'medium', 'high'];
const FACE_LIGHT_COLOR = '#ffe4c4';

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

/** Conditions the tester taps while the night-test log runs (they are written into the log). */
const NIGHT_TEST_MARKS = [
  'Lights on',
  'Dim',
  'Cabin dark',
  'Pitch dark',
  'Headlight glare',
  'Eyes closed test',
];

function DebugPanel({ view }: { view: SessionView }) {
  const f = view.face;
  const s = view.snapshot;
  const m = s?.faceMetrics;
  const td = view.trueDepth;
  const tp = view.trueDepthProfile;
  const d = m?.td;
  const n = (x: number | null | undefined, dp = 2) =>
    x == null || !Number.isFinite(x) ? '--' : x.toFixed(dp);
  return (
    <div className="grid w-full grid-cols-3 gap-1 rounded-lg bg-black/50 p-2 font-mono text-[11px]">
      {f?.source === 'truedepth' ? (
        <>
          <span>blink {n(f.eyeClosure, 2)}</span>
          <span>
            L {n(f.eyeClosureL, 2)} R {n(f.eyeClosureR, 2)}
          </span>
          <span>jaw {n(f.jawOpen, 2)}</span>
          <span>closed≥{n(d?.closedCutRaw ?? tp?.eyeClosedThreshold)}</span>
          <span>open≈{n(d?.openRaw ?? tp?.blinkOpen)}</span>
          <span>yawn≥{n(tp?.yawnJawThreshold)}</span>
          <span>
            v {n(d?.value)} {d?.logic ?? ''}
          </span>
          <span>noise {n(d?.noise)}</span>
          <span>L share {n((d?.leftShare ?? 0.5) * 100, 0)}%</span>
          <span>range {n(d?.rangeScale)}</span>
          <span>smooth {d?.windowMs ?? '--'} ms</span>
          <span>
            adapt/simple {d ? `${d.closedAdaptive ? 'C' : 'o'}/${d.closedSimple ? 'C' : 'o'}` : '--'}
          </span>
          <span>light {n(f.ambientIntensity, 0)} lm</span>
          <span>exp {n(td?.exposureMs, 1)} ms</span>
          <span>grain {n(td?.grain)}</span>
          <span>
            {td?.camera
              ? `${td.camera.fps} fps${td.camera.hdr ? ' HDR' : ''}${td.camera.lowLight ? ' night' : ''}`
              : 'camera --'}
          </span>
          <span>
            look↓ {n(f.eyeLookDown)} (+{n(d?.lookRise)}){d?.lookingDown ? ' glance guard' : ''}
          </span>
          <span>tracked {n((td?.trackedRatio10s ?? 0) * 100, 0)}%</span>
        </>
      ) : (
        <>
          <span>EAR {n(f?.ear, 3)}</span>
          <span>MAR {n(f?.mar, 3)}</span>
        </>
      )}
      <span>blinks {n(m?.blinksPerMin, 0)}/min</span>
      <span>closure {n(m?.currentClosureMs, 0)} ms</span>
      <span>max {n(m?.longestClosureMs, 0)} ms</span>
      <span>yawns {m?.yawns ?? '--'} / 5 min</span>
      <span>yawn {n(m?.meanYawnMs, 0)} ms</span>
      <span>nods {n(m?.nodsPerMin, 1)}/min</span>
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
    </div>
  );
}
