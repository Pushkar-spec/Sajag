/**
 * Face monitor: a compact live card on the drive screen with the temporal fatigue measurements
 * (eye-closure duration, blink rate, PERCLOS, yawns, nods) and the face sensor's health
 * (TrueDepth tracking share, light level and how clean the eye reading is, or camera fps).
 * Display only: it never changes scores or alerts, and shows "--" until a measurement has enough
 * history (no fake zeros).
 */
import { CALIBRATION_MIN_FACE_RATIO } from '../config/thresholds';
import type { SessionView } from '../engine/DriveSession';

const n = (x: number | null | undefined, d = 0) => (x == null || !Number.isFinite(x) ? '--' : x.toFixed(d));
const sec = (ms: number | null | undefined) => (ms == null ? '--' : `${(ms / 1000).toFixed(1)} s`);
const RELIABILITY = { good: 'good', fair: 'fair', poor: 'noisy' } as const;

export function FaceMonitor({ view }: { view: SessionView }) {
  const m = view.snapshot?.faceMetrics;
  const td = view.trueDepth;
  const isTd = view.faceSource === 'truedepth';
  const tracked = td ? td.trackedRatio10s * 100 : null;
  // Same bar the calibration uses for "enough face in view" (CALIBRATION_MIN_FACE_RATIO).
  const weakTracking = isTd && tracked != null && tracked < CALIBRATION_MIN_FACE_RATIO * 100;
  const d = isTd ? m?.td : null;
  const rel = d?.reliability ?? null;
  const tiles: { label: string; value: string; warn?: boolean }[] = [
    {
      label: 'Eyes closed now',
      value: sec(m?.currentClosureMs ?? 0),
      warn: (m?.currentClosureMs ?? 0) >= 1000,
    },
    { label: 'Longest closure (5 min)', value: sec(m?.longestClosureMs) },
    { label: 'Blinks / min', value: n(m?.blinksPerMin) },
    { label: 'PERCLOS (60 s)', value: m?.perclos == null ? '--' : `${n(m.perclos * 100)} %` },
    { label: 'Yawns (5 min)', value: m ? String(m.yawns) : '--' },
    { label: 'Mean yawn', value: sec(m?.meanYawnMs) },
    { label: 'Nods / min', value: n(m?.nodsPerMin, 1) },
    isTd
      ? {
          label: 'Face tracked (10 s)',
          value: tracked == null ? '--' : `${n(tracked)} %`,
          warn: weakTracking,
        }
      : { label: 'Camera', value: `${n(view.fps)} fps` },
  ];
  return (
    <section className="w-full rounded-xl bg-black/30 p-2 text-xs" aria-label="Face monitor">
      <div className="mb-1 flex items-center justify-between text-slate-400">
        <span className="font-semibold text-slate-200">Face monitor</span>
        <span>
          {isTd ? 'iPhone TrueDepth' : 'Camera'}
          {isTd && td?.ambientIntensity != null ? ` · light ${n(td.ambientIntensity)} lm` : ''}
          {isTd && td?.camera?.lowLight ? ' · night camera' : ''}
          {isTd && td?.faceLight ? ' · face light' : ''}
          {isTd && td?.lastStatus === 'interrupted' ? ' · paused' : ''}
        </span>
      </div>
      {isTd && (
        <div
          className={`mb-1 rounded px-2 py-1 ${
            rel === 'poor' ? 'bg-amber-700/70' : rel === 'fair' ? 'bg-amber-900/50' : 'bg-slate-800/80'
          }`}
        >
          Eye reading: <span className="font-semibold">{rel == null ? 'measuring…' : RELIABILITY[rel]}</span>
          {d?.noise != null ? ` · noise ${n(d.noise, 2)}` : ''}
          {d && rel != null ? ` · left/right ${n(d.leftShare * 100)}/${n(100 - d.leftShare * 100)} %` : ''}
        </div>
      )}
      <div className="grid grid-cols-4 gap-1">
        {tiles.map((t) => (
          <div key={t.label} className={`rounded p-1 ${t.warn ? 'bg-amber-700/70' : 'bg-slate-800/80'}`}>
            <div className="text-sm font-semibold tabular-nums">{t.value}</div>
            <div className="leading-tight text-slate-400">{t.label}</div>
          </div>
        ))}
      </div>
      {weakTracking && (
        <p className="mt-1 text-amber-300">
          TrueDepth is losing your face (too dark, or the phone is off-angle). Eye checks cannot run while the
          face is not tracked; Sajag warns you when it cannot see you.
        </p>
      )}
      {isTd && d?.reliabilityReason === 'noise' && (
        <p className="mt-1 text-amber-300">
          Dim light makes the eye reading noisy, so short blinks may be missed and PERCLOS is less exact. Add
          light on your face (Face light, a cabin light), then recalibrate in that light.
        </p>
      )}
      {isTd && d?.reliabilityReason === 'no_blinks' && (
        <p className="mt-1 text-amber-300">
          No blink seen for 30 s: the eye reading may be stuck. Check the light on your face and the phone
          angle.
        </p>
      )}
      <p className="mt-1 text-slate-500">Measurements for awareness, not a medical test.</p>
    </section>
  );
}
