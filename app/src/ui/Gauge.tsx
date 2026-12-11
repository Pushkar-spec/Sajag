/**
 * Driver Risk Score gauge (0–100), night-glass style (Patil's reference, 12 Dec 2026): a glowing
 * arc with ticks and a needle, the big number below and the state as a pill. The colour follows
 * the warning mode, so alarms stay red/amber.
 */
export function Gauge({
  value,
  color,
  label,
  textColor = color,
}: {
  value: number;
  color: string;
  label: string;
  /** Number/pill colour; white on the red/amber warning screens so it never blends in. */
  textColor?: string;
}) {
  const v = Math.max(0, Math.min(100, value));
  const cx = 130;
  const cy = 130;
  const r = 100;
  const c = Math.PI * r;
  const ang = Math.PI * (1 - v / 100); // 180° (left) .. 0° (right)
  const nx = cx + (r - 50) * Math.cos(ang); // short needle: stays inside the 0/50/100 labels
  const ny = cy - (r - 50) * Math.sin(ang);
  const dx = cx + r * Math.cos(ang);
  const dy = cy - r * Math.sin(ang);
  const ticks = Array.from({ length: 21 }, (_, i) => i * 5);
  const arc = `M${cx - r} ${cy} A${r} ${r} 0 0 1 ${cx + r} ${cy}`;
  return (
    <div className="flex flex-col items-center">
      <svg
        viewBox="0 0 260 150"
        className="w-72 max-w-full"
        role="img"
        aria-label={`Risk ${Math.round(v)}: ${label}`}
      >
        <defs>
          <filter id="gauge-glow" filterUnits="userSpaceOnUse" x="0" y="0" width="260" height="150">
            <feGaussianBlur stdDeviation="5" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        {/* outer hairline ring */}
        <path
          d={`M${cx - r - 16} ${cy} A${r + 16} ${r + 16} 0 0 1 ${cx + r + 16} ${cy}`}
          fill="none"
          stroke="rgba(148,163,184,0.18)"
          strokeWidth="1"
        />
        <path d={arc} fill="none" stroke="rgba(148,163,184,0.16)" strokeWidth="12" strokeLinecap="round" />
        <path
          d={arc}
          fill="none"
          stroke={color}
          strokeWidth="12"
          strokeLinecap="round"
          strokeDasharray={`${(v / 100) * c} ${c}`}
          filter="url(#gauge-glow)"
          style={{ transition: 'stroke-dasharray 0.3s, stroke 0.3s' }}
        />
        {ticks.map((t) => {
          const a = Math.PI * (1 - t / 100);
          const major = t % 25 === 0;
          const r1 = r - 14;
          const r2 = r - (major ? 24 : 19);
          return (
            <line
              key={t}
              x1={cx + r1 * Math.cos(a)}
              y1={cy - r1 * Math.sin(a)}
              x2={cx + r2 * Math.cos(a)}
              y2={cy - r2 * Math.sin(a)}
              stroke={major ? 'rgba(226,232,240,0.75)' : 'rgba(148,163,184,0.35)'}
              strokeWidth={major ? 2 : 1}
            />
          );
        })}
        {[0, 50, 100].map((t) => {
          const a = Math.PI * (1 - t / 100);
          return (
            <text
              key={t}
              x={cx + (r - 38) * Math.cos(a)}
              y={cy - (r - 38) * Math.sin(a) + (t === 50 ? 4 : -2)}
              textAnchor="middle"
              fontSize="11"
              fill="rgba(203,213,225,0.8)"
            >
              {t}
            </text>
          );
        })}
        {/* needle */}
        <line
          x1={cx}
          y1={cy}
          x2={nx}
          y2={ny}
          stroke={color}
          strokeWidth="4"
          strokeLinecap="round"
          filter="url(#gauge-glow)"
          style={{ transition: 'all 0.3s' }}
        />
        <circle
          cx={dx}
          cy={dy}
          r="6"
          fill="#fff"
          filter="url(#gauge-glow)"
          style={{ transition: 'all 0.3s' }}
        />
        <circle cx={cx} cy={cy} r="11" fill="#0b1226" stroke={color} strokeWidth="3" />
      </svg>
      <div className="-mt-2 flex items-center gap-3">
        <span
          className="text-5xl font-extrabold tabular-nums"
          style={{ color: textColor, textShadow: `0 0 18px ${color}66` }}
        >
          {Math.round(v)}
        </span>
        <span
          className="rounded-full px-3 py-1 text-sm font-bold"
          style={{
            color: textColor,
            border: `1px solid ${textColor}88`,
            background: `${color}1a`,
            boxShadow: `0 0 14px ${color}33`,
          }}
        >
          {label}
        </span>
      </div>
      <div className="mt-1 text-[11px] uppercase tracking-widest text-slate-400">Driver risk score</div>
    </div>
  );
}
