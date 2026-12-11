/**
 * Drive screen: calibration progress, then the live risk gauge, reasons, speed vs limit and a
 * large I'M OK button (≥ 25% of the screen height). Full-screen red at L2+, SOS countdown at L4.
 */
import { useEffect, useRef, useState } from 'react';
import { DriveSession, type DriverView, type SessionView } from '../engine/DriveSession';
import { SIGNATURE } from '../personalization/faceSignature';
import { download } from '../sources/SessionRecorder';
import { EVENT_LABELS } from '../config/i18n';
import {
  FACE_ID_MATCH_DIST,
  FACE_ID_SWITCH_DIST,
  NO_FACE_WARN_MOVING_MS,
  TD_FACE_LIGHT_RING_VW,
  WARN_EYES_MIN_SPEED_KMH,
  WARN_MIN_SPEED_KMH,
} from '../config/thresholds';
import type { Settings } from '../sync/db';
import type { SignalSource } from '../sources/SampleBus';
import type { ReplaySource } from '../sources/ReplaySource';
import type { LiveSource } from '../sources/LiveSource';
import type { TripSummary } from '../types';
import type { WarningMode } from '../alerts/warningModes';
import { resolveFlags } from '../config/intelligence';
import { learning } from '../config/learning';
import type { TripIntelligence } from '../intelligence/tripIntelligence';
import type { DriverChoice } from './Home';
import { Gauge } from './Gauge';
import type { Band, LiveNormsView } from '../personalization/liveNorms';
import { FaceMonitor } from './FaceMonitor';
import { sendSos, syncNow } from '../sync/cloud';

/**
 * Screen per warning mode (alerts/warningModes.ts): what the driver sees. Calm modes sit on the
 * navy page; warnings turn the whole screen red/orange (Patil's screenshot, 12 Dec 2026).
 */
const MODE_UI: Record<WarningMode, { label: string; title: string; bg: string; ring: string }> = {
  none: { label: 'Monitoring', title: 'Monitoring', bg: 'bg-transparent', ring: '#5ee0f5' },
  low: { label: 'Heads up', title: 'Heads up', bg: 'bg-transparent', ring: '#facc15' },
  mid: {
    label: 'STAY ALERT',
    title: 'Stay alert',
    bg: 'bg-gradient-to-b from-[#3a0806] via-[#9a2f0c] to-[#f3b691]',
    ring: '#fdba74',
  },
  fatigue: {
    label: 'TAKE A BREAK',
    title: 'Take a break',
    bg: 'bg-gradient-to-b from-[#2e1405] via-[#9a4a0c] to-[#f2c58e]',
    ring: '#fb923c',
  },
  high: {
    label: 'WAKE UP',
    title: 'Wake up!',
    bg: 'bg-gradient-to-b from-[#5a0606] via-[#c81e1e] to-[#f87171]',
    ring: '#ff6b6b',
  },
  sos: {
    label: 'SOS',
    title: 'SOS',
    bg: 'bg-gradient-to-b from-[#450a0a] via-[#a11616] to-[#ef4444]',
    ring: '#ff6b6b',
  },
};

/** One line on screen for the cause of the current warning. */
function warningText(mode: WarningMode, reason: string | null, personal?: string | null): string {
  if (reason === 'personal_change') return personal ?? 'Change from your normal: stay alert';
  if (reason === 'eyes_closed') return mode === 'mid' ? 'Eyes closing: stay alert' : 'Eyes closed: wake up!';
  if (reason === 'no_response') return 'No response: alerting your contacts';
  if (reason === 'fatigue') return 'You seem tired: take a break soon';
  if (reason === 'look_away') return 'Eyes on the road';
  if (reason === 'speeding') return 'Speeding: slow down';
  if (reason === 'risk') return 'Risk rising: stay alert';
  return reason ? (EVENT_LABELS[reason] ?? reason) : '';
}

export function DriveScreen({
  source,
  settings,
  driver,
  onEnd,
  onSettings,
}: {
  source: SignalSource;
  settings: Settings;
  driver: DriverChoice;
  onEnd: (s: TripSummary | null, report?: unknown, intelligence?: TripIntelligence | null) => void;
  /** Saves a settings change made on this screen (demo speed). */
  onSettings?: (s: Settings) => void;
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
      ownerName: settings.driverName,
      learning: settings.learning,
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
      intelligence: {
        flags: resolveFlags(settings.intelligence),
        baselineProfileId: driver.baselineProfileId,
        driverConfirmed: driver.driverConfirmed,
        l1Voice: true,
        l1Haptic: true,
      },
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
    onEnd(summary, source.kind === 'replay' ? s.report : undefined, s.view.intelligence);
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
        <button className="rounded-xl bg-white/10 px-6 py-3" onClick={() => onEnd(null)}>
          Back
        </button>
      </div>
    );
  }

  const snap = view.snapshot;
  const warning = snap?.warning ?? null;
  const mode: WarningMode = warning?.mode ?? 'none';
  const ui = MODE_UI[mode];
  const alarm = mode === 'high' || mode === 'sos';
  const warned = mode === 'mid' || mode === 'fatigue' || alarm;
  // Speed gate (Patil, 12 Dec): face warnings only at WARN_MIN_SPEED_KMH, eye closures once rolling.
  const speed = snap?.speedKmh ?? null;
  const gateNote =
    speed == null
      ? 'Speed unknown (no GPS yet): warnings are paused. Pick a demo speed to test.'
      : speed < WARN_EYES_MIN_SPEED_KMH
        ? 'Car stopped: warnings are paused.'
        : speed < WARN_MIN_SPEED_KMH
          ? `Below ${WARN_MIN_SPEED_KMH} km/h: only long eye closures are warned.`
          : null;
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
      className={`rounded-lg px-4 py-2 ${faceLight ? 'bg-amber-200 text-slate-900' : 'border border-white/10 bg-[#1b2f52]/90'}`}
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
        <div className="relative mx-auto flex w-full max-w-5xl items-center justify-between gap-2 px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <ModeTag view={view} />
            {source.kind === 'replay' && <span className="rounded bg-indigo-700 px-2 py-1">REPLAY</span>}
            {trueDepth && <span className="rounded bg-sky-700 px-2 py-1">TrueDepth</span>}
            {source.kind === 'live' && (
              <SpeedControl
                value={(source as LiveSource).simulatedSpeedKmh}
                limitKmh={snap?.limitKmh ?? null}
                onLive={(kmh) => (source as LiveSource).setSimulatedSpeed(kmh)}
                onCommit={(kmh) => onSettings?.({ ...settings, simulatedSpeedKmh: kmh })}
              />
            )}
            {view.recording && <span className="animate-pulse rounded bg-red-600 px-2 py-1">● REC</span>}
          </div>
          <div className="flex items-center gap-2">
            {source.kind === 'live' && !trueDepth && (
              <DriverChip
                driver={view.driver}
                calibrating={view.phase !== 'driving'}
                onChoose={(c) => session.current?.setDriver(c)}
              />
            )}
            <span className="text-slate-300">{view.fps.toFixed(0)} fps</span>
          </div>
        </div>

        {view.phase === 'calibrating' ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
            {trueDepth ? (
              <div className="flex h-24 w-48 items-center justify-center rounded-2xl bg-black text-sm text-slate-300">
                TrueDepth: {view.face?.faceFound ? 'face tracked' : 'no face'}
              </div>
            ) : (
              <div
                ref={previewRef}
                className="glow-cyan h-48 w-36 overflow-hidden rounded-2xl border border-cyan-300/30 bg-black"
              />
            )}
            <h2 className="text-2xl font-bold">
              {view.calibStage === 'recognising' && !trueDepth ? 'Recognising driver…' : 'Calibrating…'}
            </h2>
            <p className="text-slate-300">
              {view.calibStep === 'eyes_closed'
                ? 'Close your eyes until you hear the next instruction.'
                : view.calibStep === 'mouth_open'
                  ? 'Open your mouth wide, like a yawn, until you hear the next instruction.'
                  : trueDepth
                    ? 'Car still, look at the road ahead for 10 seconds.'
                    : view.calibStage === 'recognising'
                      ? 'Look at the road ahead. Known drivers start in about 2 seconds.'
                      : 'New face: car still, look at the road ahead for 10 seconds.'}
            </p>
            <div className="h-2 w-64 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full bg-cyan-400 transition-all"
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
          <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-3 overflow-y-auto px-4 pb-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-4xl font-light tracking-tight sm:text-6xl">{ui.title}</h1>
                {mode !== 'none' && warning?.reason && (
                  <p className={`mt-1 ${alarm ? 'text-xl font-bold' : 'text-base'} text-white/90`}>
                    {warningText(mode, warning.reason, snap?.personal.change?.message)}
                  </p>
                )}
              </div>
              {!trueDepth && (
                <div
                  ref={previewRef}
                  className="h-16 w-14 shrink-0 overflow-hidden rounded-xl border border-white/20 bg-black sm:h-20 sm:w-16"
                />
              )}
            </div>
            <div className="glass grid w-full items-center gap-5 rounded-3xl p-4 sm:p-6 md:grid-cols-2">
              <div>
                <h2 className="mb-1 text-center font-bold">Driver Risk Score</h2>
                <Gauge value={snap?.risk ?? 0} color={ui.ring} label={ui.label} />
              </div>
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-2 gap-3">
                  <Bar label="Fatigue" value={snap?.fatigue ?? 0} />
                  <Bar label="Driving" value={snap?.driving ?? 0} />
                </div>
                <div className="flex items-end justify-between rounded-xl bg-black/30 p-4">
                  <div>
                    <div className="text-3xl font-bold tabular-nums">
                      {snap?.speedKmh != null ? Math.round(snap.speedKmh) : '--'}
                    </div>
                    <div className="text-xs text-slate-400">km/h</div>
                  </div>
                  <div className="text-right">
                    <div className="text-3xl font-bold tabular-nums">{snap?.limitKmh ?? '--'}</div>
                    <div className="text-xs text-slate-400">
                      limit{snap?.limitAdvisory || snap?.limitKmh == null ? ' (advisory)' : ''}
                    </div>
                  </div>
                </div>
              </div>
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
            <div className="flex w-full flex-wrap gap-2">
              {(snap?.reasons ?? []).map((r) => (
                <span key={r} className="btn-ghost rounded-full px-3 py-1 text-sm">
                  {EVENT_LABELS[r] ?? r}
                </span>
              ))}
            </div>
            {snap?.personal && <PersonalRow p={snap.personal} />}
            {gateNote && <p className="text-xs text-sky-200">{gateNote}</p>}
            {!view.motionSeen && source.kind === 'live' && (
              <p className="text-xs text-amber-300">
                No motion sensor data yet: braking and acceleration come from speed changes only.
              </p>
            )}
            {view.calibWarnings
              .filter((w) => view.motionSeen || !w.startsWith('No motion sensor'))
              .map((w) => (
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

        {/* I'M OK: smaller (Patil, 12 Dec 2026), same wide shape on every screen, always reachable */}
        <button
          className={`mx-auto aspect-[3/1] w-[min(70vw,22rem)] rounded-2xl text-3xl font-black tracking-wide shadow-xl sm:text-4xl ${
            warned ? 'bg-white text-red-800' : 'bg-[#e4f6ff] text-[#0b2a4a]'
          }`}
          onClick={() => session.current?.imOk()}
        >
          I&apos;M OK
        </button>

        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
          <button className="rounded-lg border border-white/10 bg-[#1b2f52]/90 px-4 py-2" onClick={end}>
            End trip
          </button>
          {view.phase === 'driving' && faceLightButton}
          {trueDepth && view.phase === 'driving' && (
            <button
              className="rounded-lg border border-white/10 bg-[#1b2f52]/90 px-4 py-2"
              onClick={toggleTrueDepthLog}
            >
              {view.trueDepth?.logging ? 'Save night-test log' : 'Night-test log'}
            </button>
          )}
          {source.kind === 'live' && !trueDepth && view.phase === 'driving' && (
            <button
              className="rounded-lg border border-white/10 bg-[#1b2f52]/90 px-4 py-2"
              onClick={toggleRecording}
            >
              {view.recording ? 'Stop recording' : 'Record session'}
            </button>
          )}
          {source.kind === 'replay' && (
            <div className="flex gap-1">
              {[1, 2, 4].map((r) => (
                <button
                  key={r}
                  className={`rounded px-3 py-2 ${rate === r ? 'bg-indigo-500' : 'bg-white/10'}`}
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

/** Conditions the tester taps while the night-test log runs (they are written into the log). */
const NIGHT_TEST_MARKS = [
  'Lights on',
  'Dim',
  'Cabin dark',
  'Pitch dark',
  'Headlight glare',
  'Eyes closed test',
];

/**
 * Live blink rate and blink length vs this driver's normal (learned from past trips, or a new
 * driver's first minutes this trip). Red when outside the band.
 */
function PersonalRow({ p }: { p: LiveNormsView }) {
  const r = p.limits.blinkRate;
  const m = p.limits.blinkMs;
  const whose = (b: Band) =>
    b.source === 'learned'
      ? `your normal (${b.trips} trips)`
      : b.source === 'this_trip'
        ? 'your normal (this trip)'
        : 'typical';
  const out = (v: number | null, lo: number, hi: number) => v != null && (v < lo || v > hi);
  return (
    <div className="glass grid w-full gap-2 rounded-2xl p-3 text-xs sm:grid-cols-2">
      <div>
        <span className={out(p.blinkRate, r.lo, r.hi) ? 'font-bold text-red-300' : 'font-bold text-cyan-200'}>
          Blink rate {p.blinkRate != null ? Math.round(p.blinkRate) : '--'}/min
        </span>
        <span className="text-slate-400">
          {' '}
          · {whose(r)} {Math.round(r.lo)}–{Math.round(r.hi)}
        </span>
      </div>
      <div>
        <span className={out(p.blinkMs, 0, m.hi) ? 'font-bold text-red-300' : 'font-bold text-cyan-200'}>
          Blink length {p.blinkMs != null ? Math.round(p.blinkMs) : '--'} ms
        </span>
        <span className="text-slate-400">
          {' '}
          · {whose(m)} up to {Math.round(m.hi)}
        </span>
      </div>
      {p.learningLeftMs != null && (
        <div className="text-slate-400 sm:col-span-2">
          Learning this driver&apos;s normal: {Math.ceil(p.learningLeftMs / 60_000)} min of face time left.
        </div>
      )}
    </div>
  );
}

/** Fatigue / Driving score with a thin bar (red when high), as in Patil's screenshot. */
function Bar({ label, value }: { label: string; value: number }) {
  const v = Math.max(0, Math.min(100, value));
  const color = v >= 60 ? 'bg-red-500' : v >= 40 ? 'bg-amber-400' : 'bg-cyan-300';
  return (
    <div className="rounded-xl bg-black/30 p-3">
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className="tabular-nums">{Math.round(v)}</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-600/60">
        <div className={`h-full ${color} transition-all`} style={{ width: `${v}%` }} />
      </div>
    </div>
  );
}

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
      {view.driver && (
        <span className="col-span-3">
          driver {view.driver.how} {view.driver.name ?? '-'} nearest{' '}
          {view.driver.by === 'shape' ? 'shape' : 'face code'}{' '}
          {view.driver.distance != null ? view.driver.distance.toFixed(3) : '--'} (match ≤{' '}
          {view.driver.by === 'shape' ? SIGNATURE.matchThreshold : FACE_ID_MATCH_DIST}) · face AI{' '}
          {view.faceId} · last check{' '}
          {view.driver.checkDistance != null ? view.driver.checkDistance.toFixed(3) : '--'} (switch &gt;{' '}
          {FACE_ID_SWITCH_DIST})
        </span>
      )}
      {view.cutoffs && (
        <span className="col-span-3">
          eye shut &lt; {view.cutoffs.earClosed.toFixed(3)} · yawn &gt; {view.cutoffs.yawnMar.toFixed(2)} ·
          open eye today {view.cutoffs.todayEarOpen.toFixed(3)}
          {view.cutoffs.source === 'saved'
            ? ` saved calibration, ${view.cutoffs.learnedMin ?? 0}/60 min learned`
            : view.cutoffs.usualEarOpen != null
              ? ` usual ${view.cutoffs.usualEarOpen.toFixed(3)}${view.cutoffs.adjusted ? ' (adjusted)' : ''}`
              : ` (learning ${view.cutoffs.trips}/${learning().cutoffTrips} trips)`}
        </span>
      )}
      <IntelDebug view={view} />
    </div>
  );
}

/** Spec §13 local diagnostics: flags, baseline, trend, context and their confidence. */
function IntelDebug({ view }: { view: SessionView }) {
  const i = view.snapshot?.intelligence;
  if (!i) return null;
  const on = Object.entries(i.flags)
    .filter(([, v]) => v)
    .map(([k]) => k.replace(/[A-Z].*/, ''))
    .join(',');
  const c = i.context;
  return (
    <>
      <span className="col-span-3">intel: {on || 'off'}</span>
      {i.baseline && (
        <span className="col-span-3">
          baseline {i.baseline.status} · {i.baseline.eligibleTrips} trips · {i.baseline.tripSamples} samples
          {i.baseline.remount ? ' · REMOUNT' : ''}
        </span>
      )}
      {i.trend && (
        <span className="col-span-3">
          trend {i.trend.status} · {i.trend.trendScore} · cover {(i.trend.coverage * 100).toFixed(0)}% ·{' '}
          {i.trend.indicators.join('+') || '-'}
        </span>
      )}
      {c && (
        <span className="col-span-3">
          ctx ×{c.result.combinedMultiplier.toFixed(2)} · {c.ctx.localTimeBucket} · road{' '}
          {c.ctx.roadClass.value ?? '?'} · light {c.ctx.lighting.value ?? '?'} · {c.ctx.contextConfidence}
        </span>
      )}
      {Object.keys(i.errors).length > 0 && (
        <span className="col-span-3 text-red-300">intel errors: {JSON.stringify(i.errors)}</span>
      )}
    </>
  );
}

const DRIVER_HOW: Record<DriverView['how'], string> = {
  recognised: 'recognised',
  enrolled: 'face saved',
  new: 'new driver',
  fallback: 'face not measured',
  chosen: 'chosen',
  none: 'not learning',
};

/**
 * Current driver, always visible in the top bar. Picked automatically (face proportions, no
 * question); tapping the name only offers a correction if the app got it wrong.
 */
function DriverChip({
  driver,
  calibrating,
  onChoose,
}: {
  driver: DriverView | null;
  calibrating: boolean;
  onChoose: (c: string | 'new' | null) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!driver) {
    return calibrating ? <span className="rounded bg-white/10 px-2 py-1">Recognising driver…</span> : null;
  }
  const pick = (c: string | 'new' | null) => {
    onChoose(c);
    setOpen(false);
  };
  return (
    <div className="relative">
      <button
        className="rounded bg-emerald-700 px-2 py-1 font-semibold"
        onClick={() => setOpen(!open)}
        title="Tap if this is not you"
      >
        {driver.name ?? 'Unknown driver'}
        <span className="ml-1 font-normal text-emerald-200">· {DRIVER_HOW[driver.how]}</span>
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-1 flex w-56 flex-col gap-1 rounded-xl border border-white/10 bg-[#0d1530] p-2 shadow-xl">
          <span className="text-slate-400">Not {driver.name ?? 'this driver'}? Choose:</span>
          {driver.others.map((o) => (
            <button
              key={o.profileId}
              className="rounded bg-white/10 px-2 py-1 text-left"
              onClick={() => pick(o.profileId)}
            >
              {o.name}
            </button>
          ))}
          <button className="rounded bg-white/10 px-2 py-1 text-left" onClick={() => pick('new')}>
            + New driver
          </button>
          <button className="rounded bg-white/10 px-2 py-1 text-left" onClick={() => pick(null)}>
            Don&apos;t learn this trip
          </button>
        </div>
      )}
    </div>
  );
}

/** Parked-demo speed, changeable during the trip (replaces GPS speed; "GPS" = real speed). */
/**
 * Demo speed (Patil, 12 Dec 2026): a button that opens a slider. Dragging it sets the simulated
 * speed live, so a fast drag down is harsh braking and a fast drag up is a sudden acceleration
 * (pipeline/speed/speedChange.ts); above the limit is speeding. "Use GPS" goes back to real speed.
 */
function SpeedControl({
  value,
  limitKmh,
  onLive,
  onCommit,
}: {
  value: number | null;
  limitKmh: number | null;
  onLive: (kmh: number | null) => void;
  onCommit: (kmh: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [kmh, setKmh] = useState<number | null>(value);
  const set = (v: number | null) => {
    setKmh(v);
    onLive(v);
  };
  const commit = () => onCommit(kmh);
  return (
    <>
      <button
        className={`rounded px-2 py-1 ${kmh != null ? 'bg-fuchsia-700' : 'bg-white/10'}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title="Demo only: replaces GPS speed. Use GPS for real drives."
      >
        {kmh != null ? `Demo speed ${kmh} km/h` : 'Speed: GPS'} {open ? '▴' : '▾'}
      </button>
      {open && (
        <div className="absolute left-4 right-4 top-full z-40 rounded-2xl border border-white/15 bg-[#0b1a36] p-4 text-sm shadow-2xl">
          <div className="flex items-baseline justify-between">
            <span className="font-semibold">Demo speed</span>
            <span className="text-2xl font-bold tabular-nums">
              {kmh != null ? kmh : '--'} <span className="text-xs text-slate-400">km/h</span>
            </span>
          </div>
          <input
            type="range"
            aria-label="Demo speed"
            min={0}
            max={140}
            step={1}
            value={kmh ?? 0}
            className="mt-3 w-full accent-fuchsia-500"
            onChange={(e) => set(Number(e.target.value))}
            onPointerUp={commit}
            onKeyUp={commit}
          />
          <div className="relative h-4 text-[10px] text-slate-400">
            <span className="absolute left-0">0</span>
            {limitKmh != null && limitKmh > 10 && limitKmh < 130 && (
              <span
                className="absolute -translate-x-1/2 text-amber-300"
                style={{ left: `${(limitKmh / 140) * 100}%` }}
              >
                limit {limitKmh}
              </span>
            )}
            <span className="absolute right-0">140</span>
          </div>
          <p className="mt-2 text-xs text-slate-300">
            Drag down fast = harsh braking. Drag up fast = sudden acceleration. Above the limit = speeding.
          </p>
          <div className="mt-3 flex gap-2">
            <button
              className="rounded-lg border border-white/10 bg-[#1b2f52]/90 px-3 py-1.5"
              onClick={() => {
                set(null);
                onCommit(null);
              }}
            >
              Use GPS
            </button>
            <button className="rounded-lg bg-white/10 px-3 py-1.5" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * What is judging the driver right now. Driver learning (baseline, trend, context, adaptive
 * alerts, face recognition) is always on; the AI eye check joins when its model is ready by the
 * end of calibration and accepted the driver's open eyes.
 */
function ModeTag({ view }: { view: SessionView }) {
  const m = view.eyeModel;
  const aiOn = m.status === 'ready' && m.threshold != null;
  const loading = m.status === 'loading' && view.phase !== 'driving';
  const label = aiOn ? 'AI mode' : loading ? 'AI loading…' : 'Basic mode';
  const title = aiOn
    ? 'Face rules + AI eye check + personal learning'
    : loading
      ? 'Loading the AI eye check'
      : 'Face rules + personal learning (AI eye check not used this trip)';
  return (
    <span className={`rounded px-2 py-1 ${aiOn ? 'bg-emerald-700' : 'bg-white/10'}`} title={title}>
      {label}
    </span>
  );
}
