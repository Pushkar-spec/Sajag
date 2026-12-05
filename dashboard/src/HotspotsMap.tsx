/**
 * Harsh-braking / swerve hotspots on an OpenStreetMap base map. Only ~100 m cells with events
 * from at least 3 different drivers are returned by the server, so no single driver is exposed.
 */
import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import type { Api, HotspotCell } from './api';

const BENGALURU: [number, number] = [12.9716, 77.5946];
const SEQ = ['#9dc8f7', '#519ced', '#2370cd', '#0f4a96']; // one hue, light → dark

export function HotspotsMap({ api }: { api: Api }) {
  const el = useRef<HTMLDivElement>(null);
  const [cells, setCells] = useState<HotspotCell[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const map = L.map(el.current).setView(BENGALURU, 12);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    const layer = L.layerGroup().addTo(map);

    const load = async () => {
      const b = map.getBounds();
      try {
        const data = await api.hotspots([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
        setCells(data);
        setError(null);
        layer.clearLayers();
        const max = Math.max(1, ...data.map((c) => c.harsh_events));
        for (const c of data) {
          const k = c.harsh_events / max;
          const color = SEQ[Math.min(SEQ.length - 1, Math.floor(k * SEQ.length))];
          L.circle([c.lat, c.lon], {
            radius: 60 + 140 * k,
            color: '#ffffff',
            weight: 2,
            fillColor: color,
            fillOpacity: 0.85,
          })
            .bindTooltip(`${c.harsh_events} harsh events · ${c.distinct_drivers} drivers`)
            .addTo(layer);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    };
    map.on('moveend', load);
    void load();
    return () => {
      map.remove();
    };
  }, [api]);

  return (
    <section className="flex flex-col gap-2 rounded-xl bg-white p-4 shadow">
      <h2 className="font-semibold">Harsh braking, swerve and sharp-turn hotspots</h2>
      <p className="text-sm text-slate-600">
        Darker and larger circles mean more events. Only places with events from at least 3 drivers are shown.{' '}
        {cells.length} hotspot{cells.length === 1 ? '' : 's'} in view.
      </p>
      {error && <p className="text-sm text-red-700">{error}</p>}
      <div ref={el} className="h-[480px] w-full rounded-lg" />
    </section>
  );
}
