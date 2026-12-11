/**
 * Driver profile page (Patil, 12 Dec 2026): what Sajag has learned about each driver on this
 * phone, trip by trip. For every metric: average, last trip, and a straight-line trend over the
 * trips (least squares). Shows the eye and yawn cut-offs in use: the default rule for a driver
 * with no trips yet, and their learned values after that (updated after every trip).
 */
import { useEffect, useState } from 'react';
import * as T from '../config/thresholds';
import { LEARNED_MIN_TRIPS, limitsFromProfile, type Band } from '../personalization/liveNorms';
import { computeStatus, qualityOf } from '../personalization/baselineEngine';
import { listBaselines } from '../personalization/baselineRepository';
import { MIN_TREND_TRIPS, seriesOf, trendOf, type Trend } from '../personalization/trends';
import type { PersonalBaselineProfile } from '../types';

const STATUS: Record<string, string> = {
  collecting: 'Learning',
  provisional: 'Learning',
  active: 'Profile in use',
  stale: 'Needs a fresh trip',
  disabled: 'Off',
};

interface Card {
  id: string;
  title: string;
  unit: string;
  digits: number;
  /** What a rising line means, in plain words. */
  upMeans?: string;
}

const CARDS: Card[] = [
  { id: 'blink_rate', title: 'Blink rate', unit: 'per min', digits: 1, upMeans: 'blinking more often' },
  { id: 'blink_duration_ms', title: 'Normal blink length', unit: 'ms', digits: 0, upMeans: 'slower blinks' },
  { id: 'open_eye_ear', title: 'Eye openness', unit: 'EAR', digits: 3, upMeans: 'eyes more open' },
  { id: 'head_yaw_variability_deg', title: 'Head movement', unit: '°', digits: 1 },
  { id: 'braking_g', title: 'Typical braking', unit: 'g', digits: 2, upMeans: 'harder braking' },
  { id: 'lateral_g', title: 'Typical cornering', unit: 'g', digits: 2, upMeans: 'sharper turns' },
  { id: 'trip_duration_min', title: 'Trip length', unit: 'min', digits: 0 },
];

/** Dots per trip, the fitted line, and a dashed average. */
function TrendChart({ t, digits }: { t: Trend; digits: number }) {
  const W = 300;
  const H = 96;
  const pad = { l: 34, r: 8, t: 8, b: 16 };
  const n = t.points.length;
  const fitted = t.slope != null ? [t.intercept!, t.intercept! + t.slope * (n - 1)] : [];
  const all = [...t.points, ...fitted];
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (hi - lo < 1e-9) {
    lo -= 1;
    hi += 1;
  }
  const span = hi - lo;
  lo -= span * 0.1;
  hi += span * 0.1;
  const x = (i: number) => pad.l + (n === 1 ? (W - pad.l - pad.r) / 2 : (i / (n - 1)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Value per trip with trend line">
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="#475569" strokeWidth="1" />
      <text x={pad.l - 4} y={y(hi - span * 0.1) + 3} textAnchor="end" fontSize="9" fill="#94a3b8">
        {(hi - span * 0.1).toFixed(digits)}
      </text>
      <text x={pad.l - 4} y={y(lo + span * 0.1) + 3} textAnchor="end" fontSize="9" fill="#94a3b8">
        {(lo + span * 0.1).toFixed(digits)}
      </text>
      <text x={pad.l} y={H - 4} fontSize="9" fill="#94a3b8">
        trip 1
      </text>
      <text x={W - pad.r} y={H - 4} textAnchor="end" fontSize="9" fill="#94a3b8">
        trip {n}
      </text>
      <line
        x1={pad.l}
        x2={W - pad.r}
        y1={y(t.mean)}
        y2={y(t.mean)}
        stroke="#64748b"
        strokeWidth="1"
        strokeDasharray="4 3"
      />
      {fitted.length === 2 && (
        <line x1={x(0)} x2={x(n - 1)} y1={y(fitted[0])} y2={y(fitted[1])} stroke="#38bdf8" strokeWidth="2" />
      )}
      {t.points.map((v, i) => (
        <circle
          key={i}
          cx={x(i)}
          cy={y(v)}
          r={i === n - 1 ? 3.5 : 2.5}
          fill={i === n - 1 ? '#34d399' : '#cbd5e1'}
        />
      ))}
    </svg>
  );
}

function MetricCard({ p, c }: { p: PersonalBaselineProfile; c: Card }) {
  const t = trendOf(seriesOf(p, c.id));
  if (!t) return null;
  const stat = p.metrics[c.id];
  const d = c.digits;
  const slopeTxt =
    t.slope == null
      ? `trend after ${MIN_TREND_TRIPS} trips`
      : `${t.slope >= 0 ? '+' : ''}${t.slope.toFixed(d + 1)} ${c.unit} per trip`;
  const meaning =
    t.slope != null && c.upMeans && Math.abs(t.slope) * t.points.length > 0.1 * Math.abs(t.mean)
      ? t.slope > 0
        ? `Trend: ${c.upMeans}.`
        : `Trend: the opposite of ${c.upMeans}.`
      : t.slope != null
        ? 'Trend: steady.'
        : '';
  return (
    <div className="glass rounded-2xl p-3">
      <div className="flex items-baseline justify-between">
        <div className="font-semibold">{c.title}</div>
        <div className="text-xs text-slate-400">
          {t.points.length} trip(s){stat ? ` · ${qualityOf(stat) === 'high' ? 'sure' : 'learning'}` : ''}
        </div>
      </div>
      <div className="mt-1 grid grid-cols-3 gap-2 text-center">
        <div>
          <div className="text-lg font-bold">{t.mean.toFixed(d)}</div>
          <div className="text-[11px] text-slate-400">average {c.unit}</div>
        </div>
        <div>
          <div className="text-lg font-bold text-emerald-300">{t.last.toFixed(d)}</div>
          <div className="text-[11px] text-slate-400">last trip</div>
        </div>
        <div>
          <div className="text-sm font-bold text-sky-300">
            {t.slope == null ? '–' : slopeTxt.split(' ')[0]}
          </div>
          <div className="text-[11px] text-slate-400">
            {t.slope == null ? slopeTxt : `${c.unit} per trip`}
          </div>
        </div>
      </div>
      <TrendChart t={t} digits={d} />
      <div className="text-[11px] text-slate-400">
        Dots: each trip (green = last). Blue: trend line. Dashed: average. {meaning}
      </div>
    </div>
  );
}

/** The live "sudden change" limits this driver's NEXT trip will use (updated after every trip). */
function LiveLimits({ p }: { p: PersonalBaselineProfile }) {
  const l = limitsFromProfile(p);
  const src = (b: Band) =>
    b.source === 'learned'
      ? `learned from ${b.trips} trips`
      : `default until ${LEARNED_MIN_TRIPS} trips; a new driver's first 5 min set it live`;
  return (
    <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 border-t border-white/10 pt-2">
      <dt className="col-span-2 font-semibold">Sudden-change warning (next trip)</dt>
      <dt className="text-slate-300">Blink rate normal band</dt>
      <dd className="font-semibold">
        {Math.round(l.blinkRate.lo)}–{Math.round(l.blinkRate.hi)} /min
      </dd>
      <dt className="col-span-2 text-xs text-slate-400">{src(l.blinkRate)}</dt>
      <dt className="text-slate-300">Blink length up to</dt>
      <dd className="font-semibold">{Math.round(l.blinkMs.hi)} ms</dd>
      <dt className="col-span-2 text-xs text-slate-400">{src(l.blinkMs)}</dt>
      <dt className="col-span-2 text-xs text-slate-400">
        Outside the band for 1 min while driving at {T.WARN_MIN_SPEED_KMH} km/h or more: a heads-up and one
        beep.
      </dt>
    </dl>
  );
}

function Thresholds({ p }: { p: PersonalBaselineProfile }) {
  const c = p.savedCalibration;
  return (
    <div className="glass rounded-2xl p-3 text-sm">
      <div className="mb-1 font-semibold">Thresholds in use</div>
      {c ? (
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
          <dt className="text-slate-300">Eyes count as shut below</dt>
          <dd className="font-semibold">EAR {c.earClosedThreshold.toFixed(3)}</dd>
          <dt className="text-slate-300">Open eye (learned)</dt>
          <dd className="font-semibold">EAR {c.earOpen.toFixed(3)}</dd>
          <dt className="text-slate-300">Yawn when mouth opens above</dt>
          <dd className="font-semibold">MAR {(c.marClosed + T.YAWN_MAR_DELTA).toFixed(2)}</dd>
          <dt className="col-span-2 text-xs text-slate-400">
            Learned for {p.driverLocalId}: first calibration, then refined every 5 min of driving (
            {Math.round(c.learnedMs / 60_000)} of 60 min done) and kept within 15 % of the first value.
            Updated {c.updatedAt.slice(0, 10)}.
          </dt>
        </dl>
      ) : (
        <div className="text-slate-300">
          <div className="mb-1 inline-block rounded bg-amber-800/60 px-2 py-0.5 text-xs">
            Default (new driver)
          </div>
          <p>
            Eyes count as shut below {Math.round(T.CALIBRATION_EAR_CLOSED_RATIO * 100)} % of the open eye
            measured in the 10 s calibration (between EAR {T.CALIBRATION_EAR_CLOSED_MIN} and{' '}
            {T.CALIBRATION_EAR_CLOSED_MAX}). A yawn is the mouth opening {T.YAWN_MAR_DELTA} above its resting
            size. Learned values replace these after the first trip.
          </p>
        </div>
      )}
      <LiveLimits p={p} />
      <p className="mt-2 text-xs text-slate-400">
        Same for every driver: long blink {T.LONG_BLINK_MS / 1000} s, microsleep {T.MICROSLEEP_MS / 1000} s,
        looking away {T.OVERRIDE_LOOK_AWAY_MS / 1000} s at speed.
      </p>
    </div>
  );
}

export function ProfilePage({ activeId, onBack }: { activeId: string | null; onBack: () => void }) {
  const [profiles, setProfiles] = useState<PersonalBaselineProfile[] | null>(null);
  const [sel, setSel] = useState<string | null>(activeId);
  useEffect(() => {
    listBaselines()
      .then((ps) => {
        setProfiles(ps);
        setSel((s) => (s && ps.some((p) => p.profileId === s) ? s : (ps[0]?.profileId ?? null)));
      })
      .catch(() => setProfiles([]));
  }, []);
  const p = profiles?.find((x) => x.profileId === sel) ?? null;
  const known = CARDS.filter((c) => p && trendOf(seriesOf(p, c.id)));
  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col gap-3 p-4">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Driver profiles</h1>
        <button className="rounded bg-white/10 px-3 py-1 text-sm" onClick={onBack}>
          Back
        </button>
      </header>
      {profiles == null ? (
        <p className="text-slate-400">Loading…</p>
      ) : profiles.length === 0 ? (
        <p className="glass rounded-2xl p-3 text-sm text-slate-300">
          No drivers yet. The first trip creates a profile; every trip after that updates it.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {profiles.map((x) => (
              <button
                key={x.profileId}
                className={`rounded-full px-3 py-1 text-sm ${x.profileId === sel ? 'bg-cyan-400 font-semibold text-slate-900' : 'bg-white/10'}`}
                onClick={() => setSel(x.profileId)}
              >
                {x.driverLocalId}
              </button>
            ))}
          </div>
          {p && (
            <>
              <div className="glass rounded-2xl p-3 text-sm">
                <div className="text-lg font-semibold">{p.driverLocalId}</div>
                <div className="text-slate-300">
                  {STATUS[computeStatus(p, new Date())]} · {p.eligibleTripCount} trip(s) learned
                  {p.excludedTripCount ? `, ${p.excludedTripCount} not used` : ''}
                  {p.lastEligibleTripAt ? ` · last ${p.lastEligibleTripAt.slice(0, 10)}` : ''}
                </div>
                <div className="text-xs text-slate-400">
                  Face {p.faceDescriptor ? `saved (${p.faceDescriptor.n} trips)` : 'not saved yet'} · numbers
                  only, kept on this phone
                </div>
              </div>
              <Thresholds p={p} />
              {known.length === 0 ? (
                <p className="glass rounded-2xl p-3 text-sm text-slate-300">
                  No trips learned yet. After a trip of a few minutes the averages and trends appear here, and
                  every later trip adds a point.
                </p>
              ) : (
                known.map((c) => <MetricCard key={c.id} p={p} c={c} />)
              )}
              <p className="text-xs text-slate-500">
                Each point is one trip&apos;s typical value. The trend line is a least-squares fit over the
                trips; it needs {MIN_TREND_TRIPS} trips and only describes, it never changes an alarm.
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}
