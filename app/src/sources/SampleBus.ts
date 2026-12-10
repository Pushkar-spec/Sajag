/**
 * SampleBus: the single timeline every signal travels on (docs/ARCHITECTURE.md §2).
 * Sources publish timestamped Samples; the pipeline subscribes. It never transforms samples.
 */
import type { Sample } from '../types';

export type Listener = (s: Sample) => void;

export class SampleBus {
  private listeners = new Set<Listener>();
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  publish(s: Sample) {
    for (const fn of this.listeners) fn(s);
  }
}

/** Common interface for LiveSource and ReplaySource: swappable with zero detector changes. */
export interface SignalSource {
  readonly kind: 'live' | 'replay';
  readonly video: HTMLVideoElement | null;
  /**
   * Where face features come from. 'camera' (default): `frame` samples for MediaPipe.
   * 'truedepth': ready-made `face` samples from the iPhone TrueDepth plugin, no frames.
   */
  readonly face?: 'camera' | 'truedepth';
  start(bus: SampleBus): Promise<void>;
  stop(): void;
}
