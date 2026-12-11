/**
 * What Sajag has learned about one driver (Patil, 12 Dec 2026): blink rate, blink length, eye
 * opening, the eye-shut and yawn cut-offs in use, head pose, driving style and trip length.
 * Read-only, from the profile stored on this phone.
 */
import { YAWN_MAR_DELTA } from '../config/thresholds';
import { median } from '../lib/math';
import { qualityOf } from '../personalization/baselineEngine';
import { METRICS, type MetricId } from '../personalization/metrics';
import type { PersonalBaselineProfile } from '../types';

const CONFIDENCE: Record<string, string> = { high: 'sure', medium: 'fair', low: 'early' };

interface Row {
  label: string;
  value: string;
  note?: string;
}

const fmt = (v: number, d: number) => v.toFixed(d);

/** Usual value and normal range of one learned metric, or null when not learned yet. */
function metricRow(p: PersonalBaselineProfile, id: MetricId, d: number, unit?: string): Row | null {
  const m = p.metrics[id];
  if (!m) return null;
  const u = unit ?? METRICS[id].unit;
  const range = m.p10 != null && m.p90 != null ? `usually ${fmt(m.p10, d)} to ${fmt(m.p90, d)}` : undefined;
  return {
    label: METRICS[id].label,
    value: `${fmt(m.median, d)} ${u}`,
    note: [range, `${m.tripCount} trip(s), ${CONFIDENCE[qualityOf(m)]}`].filter(Boolean).join(' · '),
  };
}

export function metricRows(p: PersonalBaselineProfile): Row[] {
  const rows: (Row | null)[] = [];
  const rates = p.blinkRateTrips ?? [];
  if (rates.length)
    rows.push({
      label: 'Blink rate',
      value: `${fmt(median(rates)!, 1)} per min`,
      note: `last trip ${fmt(rates[rates.length - 1], 1)} · ${rates.length} trip(s) · shown only, never alarmed on`,
    });
  rows.push(metricRow(p, 'blink_duration_ms', 0, 'ms'));
  rows.push(metricRow(p, 'open_eye_ear', 3));
  const c = p.savedCalibration;
  if (c) {
    rows.push({
      label: 'Eyes count as shut below',
      value: `EAR ${fmt(c.earClosedThreshold, 3)}`,
      note: `70 % of open eye ${fmt(c.earOpen, 3)} · refined from ${Math.round(c.learnedMs / 60_000)} of 60 min driving`,
    });
    rows.push({
      label: 'Yawn when mouth opens above',
      value: `MAR ${fmt(c.marClosed + YAWN_MAR_DELTA, 2)}`,
      note: `resting mouth ${fmt(c.marClosed, 2)}`,
    });
  }
  rows.push(metricRow(p, 'neutral_yaw_deg', 1));
  rows.push(metricRow(p, 'neutral_pitch_deg', 1));
  rows.push(metricRow(p, 'head_yaw_variability_deg', 1, '°'));
  rows.push(metricRow(p, 'braking_g', 2));
  rows.push(metricRow(p, 'accel_g', 2));
  rows.push(metricRow(p, 'lateral_g', 2));
  rows.push(metricRow(p, 'trip_duration_min', 0));
  rows.push({
    label: 'Face recognition',
    value: p.faceDescriptor ? 'Face saved' : p.faceSignature ? 'Face shape only' : 'Not yet',
    note: p.faceDescriptor ? `from ${p.faceDescriptor.n} trip(s); stays on this phone` : undefined,
  });
  return rows.filter((r): r is Row => r != null);
}

export function DriverMetrics({ profile }: { profile: PersonalBaselineProfile }) {
  const rows = metricRows(profile);
  const learned = profile.eligibleTripCount;
  return (
    <div className="mt-1 rounded bg-slate-900/60 p-2">
      <div className="mb-1 text-slate-400">
        Learned from {learned} trip(s)
        {profile.excludedTripCount ? `, ${profile.excludedTripCount} not used` : ''}
        {profile.lastEligibleTripAt ? ` · last ${profile.lastEligibleTripAt.slice(0, 10)}` : ''}
      </div>
      {rows.length <= 1 && learned === 0 ? (
        <p className="text-slate-400">Nothing learned yet: drive a trip of a few minutes first.</p>
      ) : (
        <dl className="flex flex-col gap-1">
          {rows.map((r) => (
            <div key={r.label} className="flex flex-col">
              <div className="flex justify-between gap-2">
                <dt className="text-slate-300">{r.label}</dt>
                <dd className="font-semibold text-slate-100">{r.value}</dd>
              </div>
              {r.note && <div className="text-[11px] text-slate-500">{r.note}</div>}
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
