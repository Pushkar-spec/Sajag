// Fetches the MediaPipe Face Landmarker model, copies the tasks-vision WASM runtime and the
// trained eye-state and driving-event models (ml/artifacts/models) into public/, so the app never loads them from a
// CDN at runtime.
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const modelPath = join(root, 'public/models/face_landmarker.task');
const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const wasmDst = join(root, 'public/mediapipe-wasm');

if (existsSync(wasmSrc)) {
  mkdirSync(wasmDst, { recursive: true });
  for (const f of readdirSync(wasmSrc)) copyFileSync(join(wasmSrc, f), join(wasmDst, f));
  console.log('[fetch-models] copied MediaPipe WASM runtime');
}

// Synthetic sensor logs for replay mode (see scripts/make_sensor_log.py), served at /replays/samples.
const samplesSrc = join(root, '../replays/samples');
const samplesDst = join(root, 'public/replays/samples');
if (existsSync(samplesSrc)) {
  mkdirSync(samplesDst, { recursive: true });
  const names = readdirSync(samplesSrc).filter((f) => f.endsWith('.jsonl'));
  for (const f of names) copyFileSync(join(samplesSrc, f), join(samplesDst, f));
  writeFileSync(join(samplesDst, 'index.json'), JSON.stringify(names));
  console.log(`[fetch-models] copied ${names.length} sample sensor logs`);
}

// TF.js graph models trained in ml/ (docs/MODELS_AND_TRAINING.md §2–3): the eye-state model and
// the driving-event 1D-CNN. golden.json is a test fixture, not needed at runtime.
for (const name of ['eye_state', 'driving_events']) {
  const src = join(root, '../ml/artifacts/models', name);
  const dst = join(root, 'public/models', name);
  if (!existsSync(src)) continue;
  mkdirSync(dst, { recursive: true });
  const names = readdirSync(src).filter((f) => f !== 'golden.json');
  for (const f of names) copyFileSync(join(src, f), join(dst, f));
  console.log(`[fetch-models] copied ${name} model (${names.length} files)`);
}

if (!existsSync(modelPath)) {
  mkdirSync(dirname(modelPath), { recursive: true });
  try {
    const res = await fetch(MODEL_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    writeFileSync(modelPath, Buffer.from(await res.arrayBuffer()));
    console.log('[fetch-models] downloaded face_landmarker.task');
  } catch (err) {
    console.warn(
      `[fetch-models] could not download the model (${err.message}). Download it manually to ${modelPath}`,
    );
  }
}
