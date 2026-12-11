/**
 * Drive screen: calibration progress, then the live risk gauge, reasons, speed vs limit and a
 * large I'M OK button (≥ 25% of the screen height). Full-screen red at L2+, SOS countdown at L4.
 */
import { useEffect, useRef, useState } from 'react';
import { DriveSession, type DriverView, type SessionView } from '../engine/DriveSession';
import { SIGNATURE } from '../personalization/faceSignature';
import { download } from '../sources/SessionRecorder';
import { EVENT_LABELS } from '../config/i18n';
import { FACE_ID_MATCH_DIST, FACE_ID_SWITCH_DIST, NO_FACE_WARN_MOVING_MS } from '../config/thresholds';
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
import { sendSos, syncNow } from '../sync/cloud';

/** Screen per warning mode (alerts/warningModes.ts): what the driver sees. */
const MODE_UI: Record<WarningMode, { label: string; bg: string; ring: string }> = {
  none: { label: 'Monitoring', bg: 'bg-transparent', ring: '#22d3ee' },
  low: { label: 'Heads up', bg: 'bg-transparent', ring: '#facc15' },
  mid: { label: 'STAY ALERT', bg: 'bg-amber-900', ring: '#f59e0b' },
  fatigue: { label: 'TAKE A BREAK', bg: 'bg-orange-950', ring: '#f97316' },
  high: { label: 'WAKE UP', bg: 'bg-red-700', ring: '#ef4444' },
  sos: { label: 'SOS', bg: 'bg-red-900', ring: '#ef4444' },
};

/** One line on screen for the cause of the current warning. */
function warningText(mode: WarningMode, reason: string | null): string {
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
    const summary = await s.end();
    onEnd(summary, source.kind === 'replay' ? s.report : undefined, s.view.intelligence);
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
  // Calm modes sit on navy glass; warning modes keep their full red/amber screen (the glass would dim it).
  const card = ui.bg === 'bg-transparent' ? 'glass' : 'border border-white/20 bg-black/20';
  const alarm = mode === 'high' || mode === 'sos';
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
      <div className="mx-auto flex w-full max-w-xl items-center justify-between gap-2 p-3 text-xs">
        <div className="flex items-center gap-2">
          <ModeTag view={view} />
          {source.kind === 'replay' && <span className="rounded bg-indigo-700 px-2 py-1">REPLAY</span>}
          {source.kind === 'live' && (
            <DemoSpeed
              value={(source as LiveSource).simulatedSpeedKmh}
              onChange={(kmh) => {
                (source as LiveSource).setSimulatedSpeed(kmh);
                onSettings?.({ ...settings, simulatedSpeedKmh: kmh });
              }}
            />
          )}
          {view.recording && <span className="animate-pulse rounded bg-red-600 px-2 py-1">● REC</span>}
        </div>
        <div className="flex items-center gap-2">
          {source.kind === 'live' && (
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
          <div
            ref={previewRef}
            className="glow-cyan h-48 w-36 overflow-hidden rounded-2xl border border-cyan-300/30 bg-black"
          />
          <h2 className="text-2xl font-bold">
            {view.calibStage === 'recognising' ? 'Recognising driver…' : 'Calibrating…'}
          </h2>
          <p className="text-slate-300">
            {view.calibStage === 'recognising'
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
        </div>
      ) : (
        <div className="mx-auto flex min-h-0 w-full max-w-xl flex-1 flex-col items-center gap-3 overflow-y-auto px-4 pb-2">
          <div className={`${card} relative w-full rounded-3xl px-3 pb-3 pt-4`}>
            <Gauge
              value={snap?.risk ?? 0}
              color={ui.ring}
              label={ui.label}
              textColor={ui.bg === 'bg-transparent' ? ui.ring : '#ffffff'}
            />
            <div
              ref={previewRef}
              className="absolute right-3 top-3 h-20 w-14 overflow-hidden rounded-xl border border-white/10 bg-black opacity-80"
            />
          </div>
          {mode !== 'none' && warning?.reason && (
            <div
              className={`w-full rounded-xl text-center font-semibold ${
                mode === 'low'
                  ? 'bg-yellow-400/20 px-3 py-1 text-sm text-yellow-100'
                  : alarm
                    ? 'bg-white px-4 py-3 text-2xl text-red-700'
                    : 'bg-black/40 px-4 py-2 text-lg'
              }`}
            >
              {warningText(mode, warning.reason)}
            </div>
          )}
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
          <div
            className={`${card} grid w-full grid-cols-3 divide-x divide-white/10 rounded-2xl py-3 text-center`}
          >
            <Stat label="Fatigue" value={Math.round(snap?.fatigue ?? 0)} level={snap?.fatigue ?? 0} />
            <Stat label="Driving" value={Math.round(snap?.driving ?? 0)} level={snap?.driving ?? 0} />
            <Stat
              label={`km/h · limit ${snap?.limitKmh ?? '--'}${snap?.limitAdvisory ? '*' : ''}`}
              value={snap?.speedKmh != null ? Math.round(snap.speedKmh) : '--'}
            />
          </div>
          <div className="flex min-h-8 w-full flex-wrap gap-2">
            {(snap?.reasons ?? []).map((r) => (
              <span key={r} className="btn-ghost rounded-full px-3 py-1 text-sm">
                {EVENT_LABELS[r] ?? r}
              </span>
            ))}
          </div>
          {!view.motionSeen && source.kind === 'live' && (
            <p className="text-xs text-amber-300">No motion sensor data yet: driving events are off.</p>
          )}
          {view.calibWarnings
            .filter((w) => view.motionSeen || !w.startsWith('No motion sensor'))
            .map((w) => (
              <p key={w} className="text-xs text-amber-300">
                {w}
              </p>
            ))}
          {debug && <DebugPanel view={view} />}
        </div>
      )}

      {/* I'M OK: ≥ 25% of screen height, always reachable */}
      <button
        className={`mx-3 rounded-3xl text-4xl font-black tracking-wide sm:mx-auto sm:w-full sm:max-w-xl ${
          alarm
            ? 'bg-white text-red-700'
            : 'glow-cyan bg-gradient-to-b from-cyan-300 to-cyan-500 text-slate-900'
        }`}
        style={{ minHeight: '26vh' }}
        onClick={() => session.current?.imOk()}
      >
        I&apos;M OK
      </button>

      <div className="mx-auto flex w-full max-w-xl items-center justify-between gap-2 p-3 text-sm">
        <button className="btn-ghost rounded-xl px-4 py-2" onClick={end}>
          End trip
        </button>
        {source.kind === 'live' && view.phase === 'driving' && (
          <button className="btn-ghost rounded-xl px-4 py-2" onClick={toggleRecording}>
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
  );
}

/** One stat of the glass row under the gauge: big number, small label; red/amber when high. */
function Stat({ label, value, level }: { label: string; value: number | string; level?: number }) {
  const color =
    level == null
      ? 'text-slate-100'
      : level >= 60
        ? 'text-red-400'
        : level >= 40
          ? 'text-amber-300'
          : 'text-cyan-300';
  return (
    <div className="px-1">
      <div className={`text-2xl font-bold tabular-nums ${color}`}>{value}</div>
      <div className="text-[11px] text-slate-400">{label}</div>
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
function DemoSpeed({ value, onChange }: { value: number | null; onChange: (kmh: number | null) => void }) {
  return (
    <label
      className={`flex items-center gap-1 rounded px-2 py-1 ${value != null ? 'bg-fuchsia-700' : 'bg-white/10'}`}
      title="Demo only: replaces GPS speed. Use GPS for real drives."
    >
      <span>{value != null ? 'SIMULATED' : 'Speed'}</span>
      <select
        aria-label="Demo speed"
        className="rounded bg-black/30 px-1"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
      >
        <option value="">GPS</option>
        <option value="0">0 km/h</option>
        <option value="30">30 km/h</option>
        <option value="50">50 km/h</option>
        <option value="80">80 km/h</option>
      </select>
    </label>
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
