/**
 * Replay setup: pick a face video, a sensors.jsonl log and an optional meta.json. The same
 * pipeline then runs on the recording, so drowsiness scenarios are tested without driving.
 */
import { useEffect, useState } from 'react';
import { primeAudio } from '../alerts/AlertManager';
import { ReplaySource } from '../sources/ReplaySource';
import { parseSensorsJsonl, type ReplayMeta } from '../sources/replayFormat';
import type { SignalSource } from '../sources/SampleBus';

export function ReplaySetup({ onStart, onBack }: { onStart: (s: SignalSource) => void; onBack: () => void }) {
  const [video, setVideo] = useState<File | null>(null);
  const [sensors, setSensors] = useState<File | null>(null);
  const [meta, setMeta] = useState<File | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [samples, setSamples] = useState<string[]>([]);
  const [sample, setSample] = useState('');
  const [offsetS, setOffsetS] = useState(0);

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}replays/samples/index.json`)
      .then((r) => (r.ok ? r.json() : []))
      .then(setSamples)
      .catch(() => setSamples([]));
  }, []);

  const start = async () => {
    primeAudio();
    try {
      const m: ReplayMeta = meta ? JSON.parse(await meta.text()) : {};
      const offset = (m.sensorOffsetMs ?? 0) + offsetS * 1000;
      let text: string | null = sensors ? await sensors.text() : null;
      if (!text && sample) {
        const r = await fetch(`${import.meta.env.BASE_URL}replays/samples/${sample}`);
        if (!r.ok) throw new Error(`Could not load ${sample}`);
        text = await r.text();
      }
      const log = text ? parseSensorsJsonl(text, offset) : [];
      if (!video) throw new Error('Choose a face video (the face model needs one to calibrate).');
      onStart(new ReplaySource(video, log, 1));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="mx-auto flex min-h-full max-w-md flex-col gap-4 p-6">
      <h1 className="text-2xl font-bold">Replay mode</h1>
      <p className="text-sm text-slate-300">
        Runs the full Sajag pipeline on a recorded session (see docs/DEMO_AND_EVALUATION.md). Calibration uses
        the first 10 seconds of the video.
      </p>
      <FilePick label="Face video (face.webm / .mp4)" accept="video/*" onPick={setVideo} file={video} />
      <FilePick
        label="Sensor log (sensors.jsonl, optional)"
        accept=".jsonl,.ndjson,.txt,application/json"
        onPick={setSensors}
        file={sensors}
      />
      {samples.length > 0 && (
        <label className="flex flex-col gap-1 rounded-xl bg-slate-800 p-4 text-sm">
          <span className="font-semibold">…or a synthetic sensor log (marked simulated)</span>
          <select
            className="rounded bg-slate-700 p-2"
            value={sample}
            onChange={(e) => setSample(e.target.value)}
          >
            <option value="">None (face only, speed unknown)</option>
            {samples.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <span className="text-xs text-slate-400">
            Pair a parked face video with a moving log, e.g. a long-blink video + swerve log = drowsy and
            swerving.
          </span>
        </label>
      )}
      <label className="flex items-center justify-between gap-2 rounded-xl bg-slate-800 p-4 text-sm">
        Shift the sensor log by (seconds)
        <input
          type="number"
          className="w-24 rounded bg-slate-700 p-2"
          value={offsetS}
          onChange={(e) => setOffsetS(Number(e.target.value) || 0)}
        />
      </label>
      <FilePick
        label="meta.json (optional, for sensorOffsetMs)"
        accept=".json,application/json"
        onPick={setMeta}
        file={meta}
      />
      {err && <p className="rounded bg-red-900/50 p-3 text-sm text-red-200">{err}</p>}
      <button className="rounded-xl bg-indigo-500 p-4 text-lg font-semibold" onClick={start}>
        Start replay
      </button>
      <button className="rounded-xl bg-slate-700 p-3" onClick={onBack}>
        Back
      </button>
    </div>
  );
}

function FilePick({
  label,
  accept,
  onPick,
  file,
}: {
  label: string;
  accept: string;
  onPick: (f: File | null) => void;
  file: File | null;
}) {
  return (
    <label className="flex flex-col gap-1 rounded-xl bg-slate-800 p-4 text-sm">
      <span className="font-semibold">{label}</span>
      <input type="file" accept={accept} onChange={(e) => onPick(e.target.files?.[0] ?? null)} />
      {file && <span className="text-xs text-slate-400">{file.name}</span>}
    </label>
  );
}
