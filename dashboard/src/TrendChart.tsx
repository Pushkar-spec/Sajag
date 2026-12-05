/**
 * 30-day trend: safety score and average risk share one 0–100 axis (no dual axis).
 * Categorical slots 1–2 of the validated palette; both series are direct-labelled and a table
 * view is available because orange sits just under 3:1 contrast on white.
 */
import { useEffect, useRef, useState } from 'react';
import {
  CategoryScale,
  Chart,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
  type Plugin,
} from 'chart.js';
import type { TrendPoint } from './api';

Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Tooltip, Legend);

const SERIES = [
  { key: 'safety_score', label: 'Safety score', color: '#257de0' },
  { key: 'avg_risk', label: 'Average risk', color: '#f47230' },
] as const;
const INK = '#191919';
const INK_2 = '#666666';
const GRID = '#e5e5e5';

/** Labels the last point of each series in text ink next to the line end. */
const endLabels: Plugin<'line'> = {
  id: 'endLabels',
  afterDatasetsDraw(chart) {
    const { ctx } = chart;
    ctx.save();
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillStyle = INK;
    ctx.textBaseline = 'middle';
    chart.data.datasets.forEach((ds, i) => {
      const meta = chart.getDatasetMeta(i);
      if (meta.hidden) return;
      for (let j = ds.data.length - 1; j >= 0; j--) {
        if (ds.data[j] != null) {
          const p = meta.data[j];
          ctx.fillText(String(ds.label), p.x + 8, p.y);
          break;
        }
      }
    });
    ctx.restore();
  },
};

export function TrendChart({ points }: { points: TrendPoint[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [table, setTable] = useState(false);

  useEffect(() => {
    if (table || !canvas.current) return;
    const chart = new Chart(canvas.current, {
      type: 'line',
      data: {
        labels: points.map((p) => p.date.slice(5)),
        datasets: SERIES.map((s) => ({
          label: s.label,
          data: points.map((p) => p[s.key]),
          borderColor: s.color,
          backgroundColor: s.color,
          borderWidth: 2,
          pointRadius: 4,
          pointHoverRadius: 6,
          pointBorderColor: '#ffffff',
          pointBorderWidth: 2,
          spanGaps: true,
          tension: 0,
        })),
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { right: 96 } },
        interaction: { mode: 'index', intersect: false },
        scales: {
          y: {
            min: 0,
            max: 100,
            grid: { color: GRID },
            ticks: { color: INK_2, stepSize: 25 },
            border: { display: false },
          },
          x: { grid: { display: false }, ticks: { color: INK_2, maxTicksLimit: 10 } },
        },
        plugins: {
          legend: { position: 'top', align: 'start', labels: { color: INK, boxWidth: 12, boxHeight: 2 } },
          tooltip: {
            backgroundColor: '#ffffff',
            titleColor: INK,
            bodyColor: INK,
            borderColor: GRID,
            borderWidth: 1,
          },
        },
      },
      plugins: [endLabels],
    });
    return () => chart.destroy();
  }, [points, table]);

  if (points.length === 0) return <p className="text-sm text-slate-500">No trips in the last 30 days.</p>;
  return (
    <div>
      <div className="flex justify-end">
        <button className="text-xs text-blue-700 underline" onClick={() => setTable((t) => !t)}>
          {table ? 'Show chart' : 'Show table'}
        </button>
      </div>
      {table ? (
        <table className="mt-2 w-full text-sm">
          <thead className="text-xs text-slate-500">
            <tr>
              <th className="text-left">Date</th>
              <th className="text-right">Safety score</th>
              <th className="text-right">Average risk</th>
              <th className="text-right">Events</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {points.map((p) => (
              <tr key={p.date} className="border-t">
                <td>{p.date}</td>
                <td className="text-right">{p.safety_score ?? '–'}</td>
                <td className="text-right">{p.avg_risk ?? '–'}</td>
                <td className="text-right">{p.events}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="relative h-64">
          <canvas ref={canvas} role="img" aria-label="Safety score and average risk per day" />
        </div>
      )}
    </div>
  );
}
