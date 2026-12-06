/**
 * TensorFlow.js, loaded on demand (dynamic import) so the app starts and runs on rules alone
 * even if this chunk never arrives. WebGL backend on phones, CPU as the fallback.
 */
import * as tf from '@tensorflow/tfjs-core';
import '@tensorflow/tfjs-backend-webgl';
import '@tensorflow/tfjs-backend-cpu';
import { loadGraphModel, type GraphModel } from '@tensorflow/tfjs-converter';

export { tf, loadGraphModel, type GraphModel };

/** Picks WebGL, falling back to CPU. Returns the backend in use. */
export async function initBackend(): Promise<string> {
  for (const name of ['webgl', 'cpu']) {
    try {
      if (await tf.setBackend(name)) {
        await tf.ready();
        return name;
      }
    } catch {
      /* try the next backend */
    }
  }
  throw new Error('no TensorFlow.js backend available');
}
