/**
 * The shipped eye-state model (ml/artifacts/models/eye_state) gives the outputs recorded at export
 * time (golden.json) when run by the same TF.js the app uses. Catches a corrupt or mismatched model.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-cpu';
import { loadGraphModel } from '@tensorflow/tfjs-converter';
import { EYE_MODEL_BASE_THRESHOLD } from '../../config/thresholds';

const dir = new URL('../../../../ml/artifacts/models/', import.meta.url);
const read = (p: string) => readFileSync(new URL(p, dir));

describe('eye-state model (TF.js)', () => {
  it('reproduces the golden outputs', async () => {
    await tf.setBackend('cpu');
    const mj = JSON.parse(read('eye_state/model.json').toString());
    const groups = mj.weightsManifest as { paths: string[]; weights: tf.io.WeightsManifestEntry[] }[];
    const bins = groups.flatMap((g) => g.paths.map((p) => read(`eye_state/${p}`)));
    const all = Buffer.concat(bins);
    const model = await loadGraphModel(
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
    const golden = JSON.parse(read('eye_state/golden.json').toString()) as {
      inputs: number[][];
      expected: number[][];
      tolerance: number;
    };
    const [h, w] = [64, 64];
    const x = tf.tidy(() =>
      tf.tile(tf.tensor4d(golden.inputs.flat(), [golden.inputs.length, h, w, 1]), [1, 1, 1, 3]),
    );
    const y = (await (model.predict(x) as tf.Tensor).array()) as number[][];
    golden.expected.forEach((e, i) => expect(Math.abs(y[i][0] - e[0])).toBeLessThan(golden.tolerance));
    x.dispose();
    model.dispose();
  }, 60_000);

  it('the app uses the operating point recorded in the manifest', () => {
    const manifest = JSON.parse(read('manifest.json').toString());
    expect(EYE_MODEL_BASE_THRESHOLD).toBe(manifest.models.eye_state.threshold);
  });
});
