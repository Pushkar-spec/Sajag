// Runs an exported TF.js graph model on golden inputs in Node (pure-JS CPU backend, the same
// kernels the phone falls back to) and writes the outputs, so verify.py can compare them with
// the float Keras model.
//   node run_tfjs.mjs <model_dir> <inputs.f32> <shape-json> <outputs.f32>
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as tf from '@tensorflow/tfjs';

const [modelDir, inputPath, shapeJson, outPath] = process.argv.slice(2);
const shape = JSON.parse(shapeJson);

const fileHandler = {
  async load() {
    const json = JSON.parse(readFileSync(resolve(modelDir, 'model.json'), 'utf8'));
    const specs = [];
    const buffers = [];
    for (const group of json.weightsManifest) {
      specs.push(...group.weights);
      for (const p of group.paths) buffers.push(readFileSync(resolve(modelDir, p)));
    }
    const all = Buffer.concat(buffers);
    return {
      modelTopology: json.modelTopology,
      weightSpecs: specs,
      weightData: all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength),
      format: json.format,
      generatedBy: json.generatedBy,
      convertedBy: json.convertedBy,
      signature: json.signature,
      userDefinedMetadata: json.userDefinedMetadata,
    };
  },
};

await tf.setBackend('cpu');
const model = await tf.loadGraphModel(fileHandler);
const raw = readFileSync(inputPath);
const data = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
const per = shape.slice(1).reduce((a, b) => a * b, 1);
const n = shape[0];
const outs = [];
const batch = 32;
for (let i = 0; i < n; i += batch) {
  const m = Math.min(batch, n - i);
  const x = tf.tensor(data.subarray(i * per, (i + m) * per), [m, ...shape.slice(1)]);
  const y = model.predict(x);
  outs.push(...(await y.data()));
  tf.dispose([x, y]);
}
writeFileSync(outPath, Buffer.from(new Float32Array(outs).buffer));
console.log(`tfjs: ${n} inputs → ${outs.length} outputs`);
