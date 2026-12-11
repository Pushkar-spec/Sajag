/**
 * Settings → "Learning times": how soon the fatigue trend and a driver's profile start to be
 * used (config/learning.ts). Never changes an alarm limit, a safety override or the ladder.
 */
import { LEARNING_CHOICES, LEARNING_DEFAULTS, type LearningSettings } from '../config/learning';
import type { Settings } from '../sync/db';

const ROWS: { key: keyof LearningSettings; label: string; help: string; unit: string }[] = [
  {
    key: 'trendStartMin',
    label: 'Fatigue trend starts after',
    help: 'Minutes it watches before it compares. Shorter answers sooner but catches fewer tiring drivers (simulation: 10 min 85 %, 4 min 75 %, 2 min 25 %).',
    unit: 'min',
  },
  {
    key: 'trendGapMin',
    label: 'Gap between trend reminders',
    help: 'Least time between two calm "take a break" prompts. Alarms are not affected.',
    unit: 'min',
  },
  {
    key: 'profileTrips',
    label: "Trips before a driver's profile is used",
    help: 'Before this, trips are only learned from, not compared.',
    unit: 'trips',
  },
  {
    key: 'cutoffTrips',
    label: 'Trips before eye and yawn memory is used',
    help: "Then each setup is kept near the driver's usual eye and mouth size.",
    unit: 'trips',
  },
];

export function LearningTimes({
  settings,
  onChange,
}: {
  settings: Settings;
  onChange: (s: Settings) => void;
}) {
  const cur = { ...LEARNING_DEFAULTS, ...settings.learning };
  return (
    <div className="flex flex-col gap-3">
      {ROWS.map((r) => (
        <label key={r.key} className="flex items-center justify-between gap-3">
          <span>
            {r.label}
            <span className="block text-xs text-slate-400">{r.help}</span>
          </span>
          <select
            className="rounded bg-slate-700 p-2"
            value={cur[r.key]}
            onChange={(e) =>
              onChange({ ...settings, learning: { ...settings.learning, [r.key]: Number(e.target.value) } })
            }
          >
            {LEARNING_CHOICES[r.key].map((v) => (
              <option key={v} value={v}>
                {v} {r.unit}
                {v === LEARNING_DEFAULTS[r.key] ? ' (default)' : ''}
                {r.key === 'trendStartMin' && v === 2 ? ' (demo only)' : ''}
              </option>
            ))}
          </select>
        </label>
      ))}
      <p className="text-xs text-slate-400">Applies from the next trip.</p>
    </div>
  );
}
