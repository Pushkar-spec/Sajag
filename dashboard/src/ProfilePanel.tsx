/**
 * Driver profile: habits per 100 km and per hour, tiredness by hour of day with risky hours
 * emphasised, safety trend, rule-based coaching, and what the driver's phone learned.
 */
import { useState } from 'react';
import {
  Api,
  EVENT_LABELS,
  HABIT_LABELS,
  hourLabel,
  signRates,
  timeAgo,
  type DriverProfile,
  type LearnedProfile,
} from './api';
import { usePoll } from './usePoll';

// Emphasis form: risky hours in categorical slot 1, the rest in a recessive gray (marks only;
// text stays in the text inks).
const ACCENT = '#257de0';
const MUTED = '#c2c2c2';

const TREND_TEXT: Record<DriverProfile['trend'], string> = {
  improving: '▲ Improving',
  worsening: '▼ Getting worse',
  steady: '● Steady',
  not_enough_data: 'Not enough trips yet',
};

export function ProfilePanel({ api, deviceId }: { api: Api; deviceId: string }) {
  const { data, error } = usePoll(() => api.profile(deviceId, 30), null, [api, deviceId]);
  if (error)
    return (
      <p className="text-sm text-slate-500">
        Driver profile is not available yet{error.includes('404') ? ' (the API needs updating)' : ''}.
      </p>
    );
  if (!data) return <p className="text-slate-500">Loading profile…</p>;
  const p = data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">Driver profile, last {p.days} days</h3>
        <span className="text-sm text-slate-600">
          {p.trips} trips · {p.distance_km} km · {p.driving_hours} h
        </span>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div>
          <p className="text-sm">
            <b>Safety trend: {TREND_TEXT[p.trend]}</b>
            {p.safety_recent != null && p.safety_previous != null && (
              <span className="text-slate-600">
                {' '}
                (last 5 trips {p.safety_recent}, 5 before {p.safety_previous})
              </span>
            )}
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
            {p.coaching.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          {p.top_risks.length > 0 && (
            <p className="mt-2 text-sm text-slate-600">
              Most frequent: {p.top_risks.map((t) => EVENT_LABELS[t] ?? t).join(', ')}
            </p>
          )}
        </div>
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-slate-500">
            <tr>
              <th className="py-1">Habit</th>
              <th className="py-1 text-right">Count</th>
              <th className="py-1 text-right">per 100 km</th>
              <th className="py-1 text-right">per hour</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {p.habits.map((h) => (
              <tr key={h.key} className="border-t">
                <td className="py-1">{HABIT_LABELS[h.key]}</td>
                <td className="py-1 text-right">{h.count}</td>
                <td className="py-1 text-right">{h.per_100km ?? '–'}</td>
                <td className="py-1 text-right">{h.per_hour ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <HourChart profile={p} />
      <Learned learned={p.learned} receivedAt={p.learned_received_at} />
    </div>
  );
}

/** 24 columns: tiredness signs per hour of driving, by hour of day (India time). */
export function HourChart({ profile }: { profile: DriverProfile }) {
  const [table, setTable] = useState(false);
  const rates = signRates(profile);
  const max = Math.max(1, ...rates.map((r) => r ?? 0));
  const risky = new Set(profile.risky_hours);
  const PLOT_H = 96;
  return (
    <figure>
      <figcaption className="mb-1 flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-semibold">Tiredness signs per hour of driving, by time of day</span>
        <button className="text-xs text-blue-700 underline" onClick={() => setTable((t) => !t)}>
          {table ? 'Show chart' : 'Show table'}
        </button>
      </figcaption>
      {table ? (
        <table className="w-full text-left text-xs tabular-nums">
          <thead className="text-slate-500">
            <tr>
              <th>Hour</th>
              <th className="text-right">Driving (min)</th>
              <th className="text-right">Signs</th>
              <th className="text-right">Signs per hour</th>
              <th>Risky</th>
            </tr>
          </thead>
          <tbody>
            {rates.map((r, h) =>
              profile.driving_min_by_hour[h] > 0 ? (
                <tr key={h} className="border-t">
                  <td>{hourLabel(h)}</td>
                  <td className="text-right">{Math.round(profile.driving_min_by_hour[h])}</td>
                  <td className="text-right">{profile.fatigue_by_hour[h]}</td>
                  <td className="text-right">{r ?? 'too little driving'}</td>
                  <td>{risky.has(h) ? 'Risky hour' : ''}</td>
                </tr>
              ) : null,
            )}
          </tbody>
        </table>
      ) : (
        <div role="img" aria-label={ariaSummary(rates, risky)}>
          <div className="flex items-end gap-[2px] border-b border-slate-300" style={{ height: PLOT_H + 16 }}>
            {rates.map((r, h) => {
              const hBar = r == null ? 0 : Math.max(2, (r / max) * PLOT_H);
              const tip = `${hourLabel(h)}: ${
                r == null
                  ? `${Math.round(profile.driving_min_by_hour[h])} min of driving (too little to judge)`
                  : `${r} signs per hour of driving (${profile.fatigue_by_hour[h]} signs in ${Math.round(profile.driving_min_by_hour[h])} min)`
              }${risky.has(h) ? ' · risky hour' : ''}`;
              return (
                <div
                  key={h}
                  data-hour={h}
                  className="group relative flex h-full flex-1 flex-col items-center justify-end hover:bg-slate-100"
                >
                  {risky.has(h) && (
                    <span className="mb-0.5 text-[10px] font-semibold text-slate-800">Risky</span>
                  )}
                  <div
                    className="w-full max-w-[24px] rounded-t"
                    style={{ height: hBar, background: risky.has(h) ? ACCENT : MUTED }}
                  />
                  <span
                    role="tooltip"
                    className={`pointer-events-none absolute bottom-full z-10 mb-1 hidden w-48 rounded bg-slate-900 p-2 text-xs text-white group-hover:block ${
                      h < 12 ? 'left-0' : 'right-0'
                    }`}
                  >
                    {tip}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-1 flex gap-[2px] text-[10px] text-slate-500">
            {rates.map((_, h) => (
              <span key={h} className="flex-1 text-center">
                {h % 3 === 0 ? String(h).padStart(2, '0') : ''}
              </span>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Hour of day (India time). Hours with under 20 min of driving are left empty. A risky hour has at
            least twice the tiredness rate of the rest of the day.
          </p>
        </div>
      )}
    </figure>
  );
}

function ariaSummary(rates: (number | null)[], risky: Set<number>) {
  const shown = rates.flatMap((r, h) => (r == null ? [] : [`${hourLabel(h)} ${r}`]));
  if (!shown.length) return 'Not enough driving yet to show tiredness by hour.';
  const r = [...risky].map(hourLabel).join(', ');
  return `Tiredness signs per hour of driving: ${shown.join('; ')}.${r ? ` Risky hours: ${r}.` : ''}`;
}

function Learned({ learned, receivedAt }: { learned: LearnedProfile | null; receivedAt: string | null }) {
  if (!learned)
    return (
      <p className="text-sm text-slate-500">
        The driver&apos;s phone has not shared what it learned yet (it does after each trip with the updated
        app).
      </p>
    );
  const pct = (x: number | null) => (x == null ? '–' : `${Math.round(x * 100)}%`);
  const rows: [string, string][] = [
    ['Trips learned from', `${learned.trips} (${learned.driving_hours.toFixed(1)} h)`],
    ['Usual safety score', learned.safety_avg?.toFixed(0) ?? '–'],
    ['Eyes-open level (EAR)', learned.ear_open?.toFixed(3) ?? '–'],
    ['Normal eye-closure share (PERCLOS)', pct(learned.perclos_normal)],
    [
      'Usually starts to tire after',
      learned.tiring_onset_min == null ? 'not seen yet' : `${Math.round(learned.tiring_onset_min)} min`,
    ],
    [
      'Risky hours (phone)',
      learned.risky_hours.length ? learned.risky_hours.map(hourLabel).join(', ') : 'none',
    ],
  ];
  return (
    <section>
      <h4 className="text-sm font-semibold">
        Learned on the driver&apos;s phone{' '}
        <span className="font-normal text-slate-500">(updated {timeAgo(receivedAt)})</span>
      </h4>
      <dl className="mt-1 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-2 border-b py-1">
            <dt className="text-slate-600">{k}</dt>
            <dd className="text-right font-medium tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
