// Fetches the MediaPipe Face Landmarker model, copies the tasks-vision WASM runtime and the
// trained eye-state model (ml/artifacts/models) into public/, so the app never loads them from a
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

// Eye-state model (TF.js graph model) trained in ml/ (docs/MODELS_AND_TRAINING.md §2).
// golden.json is a test fixture, not needed at runtime.
const eyeSrc = join(root, '../ml/artifacts/models/eye_state');
const eyeDst = join(root, 'public/models/eye_state');
if (existsSync(eyeSrc)) {
  mkdirSync(eyeDst, { recursive: true });
  const names = readdirSync(eyeSrc).filter((f) => f !== 'golden.json');
  for (const f of names) copyFileSync(join(eyeSrc, f), join(eyeDst, f));
  console.log(`[fetch-models] copied eye-state model (${names.length} files)`);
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

// Face recognition network (face-api.js FaceRecognitionNet, ResNet-34 style, 128-number face
// code; MIT, weights from dlib's public face recognition model, uint8-quantised, 6.4 MB). Used only
// to tell apart the drivers who share this phone; nothing it computes leaves the phone.
// Pinned by SHA-256 so a changed upstream file is refused, not loaded.
const FACE_ID_BASE = 'https://raw.githubusercontent.com/justadudewhohacks/face-api.js/master/weights';
const FACE_ID_FILES = {
  'face_recognition_model-weights_manifest.json':
    '6619f4126f845c1f7857f39cbd79565f375734f46e0dd25d9602f8dc21cda9f5',
  'face_recognition_model-shard1': '412566a2b8d814d84c60b8055ec5d3b3b2328ef7cd7853384e03ec3db7b053d8',
  'face_recognition_model-shard2': '69350fdecd845c532e44dd8f7d0521c773505ef46b87cc34f46640a0cc334ecc',
};
const faceIdDst = join(root, 'public/models/face_recognition');
mkdirSync(faceIdDst, { recursive: true });
const { createHash } = await import('node:crypto');
for (const [name, sha] of Object.entries(FACE_ID_FILES)) {
  const path = join(faceIdDst, name);
  if (existsSync(path)) continue;
  try {
    const res = await fetch(`${FACE_ID_BASE}/${name}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (createHash('sha256').update(buf).digest('hex') !== sha) throw new Error('checksum mismatch');
    writeFileSync(path, buf);
    console.log(`[fetch-models] downloaded ${name}`);
  } catch (err) {
    console.warn(
      `[fetch-models] face recognition model not available (${err.message}); face proportions only`,
    );
    break;
  }
}
