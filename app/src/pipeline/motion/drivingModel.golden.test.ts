/**
 * The shipped driving-event model (ml/artifacts/models/driving_events) gives the outputs recorded
 * at export time, and the app builds its input exactly like ml/driving_events/preprocess.py.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-cpu';
import { loadGraphModel } from '@tensorflow/tfjs-converter';
import * as T from '../../config/thresholds';
import type { Vec3 } from '../../types';
import { DRIVING_CLASSES } from './DrivingEventModel';
import {
  buildWindow,
  createModelWindowState,
  MODEL_CHANNELS,
  pushSample,
  vehicleChannels,
} from './modelWindow';

const models = new URL('../../../../ml/artifacts/models/', import.meta.url);
const ml = new URL('../../../../ml/driving_events/', import.meta.url);
const read = (base: URL, p: string) => readFileSync(new URL(p, base));

async function loadModel() {
  await tf.setBackend('cpu');
  const mj = JSON.parse(read(models, 'driving_events/model.json').toString());
  const groups = mj.weightsManifest as { paths: string[]; weights: tf.io.WeightsManifestEntry[] }[];
  const all = Buffer.concat(groups.flatMap((g) => g.paths.map((p) => read(models, `driving_events/${p}`))));
  return loadGraphModel(
    tf.io.fromMemory({
      modelTopology: mj.modelTopology,
      weightSpecs: groups.flatMap((g) => g.weights),
      weightData: all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength),
      format: mj.format,
      generatedBy: mj.generatedBy,
      convertedBy: mj.convertedBy,
      signature: mj.signature,
    }),
  );
}

describe('driving-event model (TF.js)', () => {
  it('reproduces the golden outputs', async () => {
    const model = await loadModel();
    const golden = JSON.parse(read(models, 'driving_events/golden.json').toString()) as {
      inputs: number[][];
      expected: number[][];
      tolerance: number;
    };
    const x = tf.tensor3d(golden.inputs.flat(), [
      golden.inputs.length,
      T.DRIVING_MODEL_WINDOW,
      MODEL_CHANNELS,
    ]);
    const y = (await (model.predict(x) as tf.Tensor).array()) as number[][];
    golden.expected.forEach((e, i) =>
      e.forEach((v, c) => expect(Math.abs(y[i][c] - v)).toBeLessThan(golden.tolerance)),
    );
    x.dispose();
    model.dispose();
  }, 60_000);

  it('the app uses the classes and input shape recorded in the manifest', () => {
    const m = JSON.parse(read(models, 'manifest.json').toString()).models.driving_events;
    expect([...DRIVING_CLASSES]).toEqual(m.classes);
    expect(m.input_shape.slice(1)).toEqual([T.DRIVING_MODEL_WINDOW, MODEL_CHANNELS]);
  });
});

describe('driving-model input (port of preprocess.py)', () => {
  it('rotates into the vehicle frame and low-passes like phone_to_model_input', () => {
    const f = JSON.parse(read(ml, 'fixtures/preprocess_golden.json').toString()) as {
      basis_rows_fwd_lat_up: Vec3[];
      t_ms: number[];
      lin_acc_phone_ms2: Vec3[];
      gyro_phone_xyz_deg_s: Vec3[];
      expected_model_input: number[][];
      tolerance: number;
    };
    const [forward, lateral, up] = f.basis_rows_fwd_lat_up;
    const s = createModelWindowState();
    f.t_ms.forEach((t, i) => {
      const got = vehicleChannels(s, t, f.lin_acc_phone_ms2[i], f.gyro_phone_xyz_deg_s[i], {
        forward,
        lateral,
        up,
      });
      // The basis in the fixture is rounded to 6 decimals, hence the slightly wider tolerance.
      got.forEach((v, c) => expect(Math.abs(v - f.expected_model_input[i][c])).toBeLessThan(2e-3));
    });
  });

  it('resamples an irregular ~60 Hz stream onto the 50 Hz grid of the last 2 s', () => {
    const s = createModelWindowState();
    const ax = { forward: [1, 0, 0] as Vec3, lateral: [0, 1, 0] as Vec3, up: [0, 0, 1] as Vec3 };
    // A constant 0.3 g forward pull: after the low-pass settles every row reads 0.3 g.
    for (let t = 0; t <= 5000; t += 1000 / 60 + ((t * 7) % 3)) {
      pushSample(s, t, [0.3 * T.G_MS2, 0, 0], [0, 0, 0], ax);
    }
    const w = buildWindow(s, s.t.at(-1)!)!;
    expect(w).not.toBeNull();
    expect(w.length).toBe(T.DRIVING_MODEL_WINDOW * MODEL_CHANNELS);
    for (let i = 0; i < T.DRIVING_MODEL_WINDOW; i++) expect(w[i * MODEL_CHANNELS]).toBeCloseTo(0.3, 3);
  });

  it('refuses a window with a gap in the motion stream', () => {
    const s = createModelWindowState();
    const ax = { forward: [1, 0, 0] as Vec3, lateral: [0, 1, 0] as Vec3, up: [0, 0, 1] as Vec3 };
    for (let t = 0; t <= 3000; t += 20) if (t < 1500 || t > 1900) pushSample(s, t, [0, 0, 0], [0, 0, 0], ax);
    expect(buildWindow(s, 3000)).toBeNull();
    expect(buildWindow(s, 1400)).toBeNull(); // not enough history before 1400 − 1980 ms
  });
});
