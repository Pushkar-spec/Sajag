/**
 * "What Sajag learned": the per-driver profile kept on this phone (numbers only), with a button
 * to forget it. See docs/REQUIREMENTS_ALIGNMENT.md §4.
 */
import { useEffect, useState } from 'react';
import { riskyHours, type DriverProfile } from '../profile/driverProfile';
import { loadDriverProfile, resetDriverProfile } from '../sync/db';

const hourLabel = (h: number) =>
  `${String(h).padStart(2, '0')}:00–${String((h + 1) % 24).padStart(2, '0')}:00`;
const r1 = (x: number | null) => (x == null ? '--' : (Math.round(x * 10) / 10).toString());

export function LearnedPanel() {
  const [p, setP] = useState<DriverProfile | null>(null);
  useEffect(() => {
    loadDriverProfile()
      .then(setP)
      .catch(() => undefined);
  }, []);
  if (!p) return null;
  const forget = async () => {
    if (!window.confirm('Forget everything Sajag learned about your driving on this phone?')) return;
    setP(await resetDriverProfile());
  };
  const risky = riskyHours(p);
  return (
    <details className="rounded-xl bg-slate-800 p-4 text-sm">
      <summary className="cursor-pointer font-semibold">
        What Sajag learned about you{' '}
        <span className="font-normal text-slate-400">
          ({p.trips} trip{p.trips === 1 ? '' : 's'}, {r1(p.drivingHours)} h)
        </span>
      </summary>
      {p.trips === 0 ? (
        <p className="mt-3 text-slate-400">
          Nothing yet. After each trip of 3 minutes or more, Sajag learns your normal eye and mouth levels,
          when you usually start to tire, your risky hours and your driving habits. It stays on this phone;
          only the numbers go to your family or fleet if you linked them.
        </p>
      ) : (
        <ul className="mt-3 space-y-1">
          <Row label="Usual safety score" value={r1(p.safetyAvg)} />
          <Row label="Eyes open level (EAR)" value={p.earOpen == null ? '--' : p.earOpen.toFixed(3)} />
          <Row
            label="Normal eye-closure share (PERCLOS)"
            value={p.perclosNormal == null ? '--' : `${Math.round(p.perclosNormal * 100)}%`}
          />
          <Row
            label="You usually start to tire after"
            value={p.tiringOnsetMin == null ? 'not seen yet' : `${Math.round(p.tiringOnsetMin)} min`}
          />
          <Row label="Risky hours" value={risky.length ? risky.map(hourLabel).join(', ') : 'none found'} />
          <Row label="Harsh events per hour" value={r1(p.harshPerHour)} />
          <Row label="Speeding minutes per hour" value={r1(p.speedingMinPerHour)} />
          <Row label="Distractions per hour" value={r1(p.distractionPerHour)} />
          <Row label="Fatigue signs per hour" value={r1(p.fatiguePerHour)} />
        </ul>
      )}
      <p className="mt-3 text-xs text-slate-400">
        Sajag uses this to keep calibration steady, remind you of breaks before you usually tire, warn you at
        your risky hours and compare each trip with your usual. It never relaxes the hard safety alarms (eyes
        closed 2 s, looking away 4 s).
      </p>
      {p.trips > 0 && (
        <button className="mt-3 rounded bg-slate-700 px-3 py-2" onClick={() => void forget()}>
          Forget what Sajag learned
        </button>
      )}
    </details>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <li className="flex justify-between gap-3">
      <span className="text-slate-300">{label}</span>
      <span className="text-right font-semibold">{value}</span>
    </li>
  );
}
