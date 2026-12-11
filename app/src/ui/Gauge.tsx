/**
 * Driver Risk Score gauge (0–100), drawn like Patil's screenshot (12 Dec 2026): a semicircle with
 * ticks and 0/25/50/75/100, the value arc in the warning colour, a needle from the hub, and the
 * big number with "/ 100" under it. The colour follows the warning mode, so alarms stay red/amber.
 */
export function Gauge({ value, color, label }: { value: number; color: string; label: string }) {
  const v = Math.max(0, Math.min(100, value));
  const cx = 150;
  const cy = 150;
  const r = 120;
  const c = Math.PI * r;
  const ang = Math.PI * (1 - v / 100); // 180° (left) .. 0° (right)
  const tip = (rad: number) => [cx + rad * Math.cos(ang), cy - rad * Math.sin(ang)];
  const [nx, ny] = tip(r - 14);
  const arc = `M${cx - r} ${cy} A${r} ${r} 0 0 1 ${cx + r} ${cy}`;
  const ticks = Array.from({ length: 21 }, (_, i) => i * 5);
  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox="0 0 300 172"
        className="w-full max-w-xs"
        role="img"
        aria-label={`Risk ${Math.round(v)}: ${label}`}
      >
        <path
          d={`M${cx - r - 10} ${cy} A${r + 10} ${r + 10} 0 0 1 ${cx + r + 10} ${cy}`}
          fill="none"
          stroke="rgba(125,211,252,0.28)"
          strokeWidth="1.5"
        />
        <path d={arc} fill="none" stroke="rgba(56,95,128,0.55)" strokeWidth="10" strokeLinecap="round" />
        <path
          d={arc}
          fill="none"
          stroke={color}
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${(v / 100) * c} ${c}`}
          style={{
            transition: 'stroke-dasharray 0.3s, stroke 0.3s',
            filter: `drop-shadow(0 0 6px ${color}88)`,
          }}
        />
        {ticks.map((t) => {
          const a = Math.PI * (1 - t / 100);
          const major = t % 25 === 0;
          const r1 = r - 18;
          const r2 = r - (major ? 30 : 24);
          return (
            <line
              key={t}
              x1={cx + r1 * Math.cos(a)}
              y1={cy - r1 * Math.sin(a)}
              x2={cx + r2 * Math.cos(a)}
              y2={cy - r2 * Math.sin(a)}
              stroke={major ? 'rgba(226,232,240,0.85)' : 'rgba(148,163,184,0.45)'}
              strokeWidth={major ? 2 : 1}
            />
          );
        })}
        {[0, 25, 50, 75, 100].map((t) => {
          const a = Math.PI * (1 - t / 100);
          return (
            <text
              key={t}
              x={cx + (r - 46) * Math.cos(a)}
              y={cy - (r - 46) * Math.sin(a) + 4}
              textAnchor="middle"
              fontSize="11"
              fill="rgba(203,213,225,0.85)"
            >
              {t}
            </text>
          );
        })}
        <line
          x1={cx}
          y1={cy}
          x2={nx}
          y2={ny}
          stroke={color}
          strokeWidth="6"
          strokeLinecap="round"
          style={{ transition: 'all 0.3s' }}
        />
        <circle cx={nx} cy={ny} r="3.5" fill="#fff" style={{ transition: 'all 0.3s' }} />
        <circle cx={cx} cy={cy} r="11" fill="#0b1a36" stroke={color} strokeWidth="3" />
      </svg>
      <div className="-mt-1 flex items-baseline gap-2">
        <span
          className="text-6xl font-bold tabular-nums"
          style={{ color, textShadow: `0 0 18px ${color}55` }}
        >
          {Math.round(v)}
        </span>
        <span className="text-base font-semibold text-slate-400">/ 100</span>
      </div>
    </div>
  );
}
