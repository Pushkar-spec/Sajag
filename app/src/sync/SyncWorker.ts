/**
 * Offline sync queue (docs/ARCHITECTURE.md §5): sends queued events, trip summaries and SOS
 * alerts to the backend when online, with exponential backoff. Every payload is idempotent on
 * a client UUID, so re-sending after a failure never creates duplicates.
 *
 * An event is sent only once it has stopped changing (an episode such as a microsleep is
 * updated under the same id while it lasts), or once its trip has ended.
 */
import { LEGACY_EVENT_TYPES, type RiskEvent, type TripSummary } from '../types';
import { ApiError, toApiEvent, type ApiClient, type SosPayload } from './api';

export const SETTLE_MS = 30_000;
export const BATCH_SIZE = 500;
export const BASE_INTERVAL_MS = 15_000;
export const MAX_BACKOFF_MS = 5 * 60_000;

export interface SyncStore {
  unsentEvents(): Promise<(RiskEvent & { updatedAt: number })[]>;
  markEventsSent(ids: string[]): Promise<void>;
  unsyncedTrips(): Promise<TripSummary[]>;
  markTripSynced(tripId: string): Promise<void>;
  pendingSos(): Promise<SosPayload[]>;
  removeSos(id: string): Promise<void>;
}

export interface SyncResult {
  events: number;
  trips: number;
  sos: number;
}

export class SyncWorker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private running = false;
  lastError: string | null = null;
  lastSyncAt: number | null = null;

  constructor(
    private readonly api: ApiClient,
    private readonly store: SyncStore,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** One pass. Throws on a transient error so the caller can back off. */
  async syncOnce(): Promise<SyncResult> {
    const result: SyncResult = { events: 0, trips: 0, sos: 0 };

    // 1. SOS first: it is the only time-critical payload.
    for (const p of await this.store.pendingSos()) {
      try {
        await this.api.sos(p);
      } catch (e) {
        if (!(e instanceof ApiError && e.permanent)) throw e;
      }
      await this.store.removeSos(p.id);
      result.sos += 1;
    }

    // 2. Events that have settled, or whose trip has ended.
    const trips = await this.store.unsyncedTrips();
    const ended = new Set(trips.map((t) => t.tripId));
    const cutoff = this.now() - SETTLE_MS;
    const ready = (await this.store.unsentEvents()).filter(
      (e) => e.updatedAt <= cutoff || ended.has(e.tripId),
    );
    // Event types added after the first release go in their own batches: an older API that
    // rejects a new type (422) then drops only those, never the core events.
    const core = ready.filter((e) => LEGACY_EVENT_TYPES.has(e.type));
    const added = ready.filter((e) => !LEGACY_EVENT_TYPES.has(e.type));
    for (const group of [core, added]) {
      for (let i = 0; i < group.length; i += BATCH_SIZE) {
        const chunk = group.slice(i, i + BATCH_SIZE);
        try {
          await this.api.sendEvents(chunk.map(toApiEvent));
        } catch (e) {
          if (!(e instanceof ApiError && e.permanent)) throw e;
          // A permanently rejected batch (e.g. 422) is dropped so it cannot block the queue.
        }
        await this.store.markEventsSent(chunk.map((e) => e.id));
        result.events += chunk.length;
      }
    }

    // 3. Trip summaries (open the trip first: idempotent, covers trips with no events).
    for (const t of trips) {
      try {
        await this.api.startTrip(t.tripId, t.startedAt);
        await this.api.closeTrip(t);
      } catch (e) {
        if (!(e instanceof ApiError && e.permanent)) throw e;
      }
      await this.store.markTripSynced(t.tripId);
      result.trips += 1;
    }
    this.lastSyncAt = this.now();
    return result;
  }

  /** Current retry delay: 15 s, doubling per consecutive failure, capped at 5 min. */
  get delayMs(): number {
    return Math.min(MAX_BACKOFF_MS, BASE_INTERVAL_MS * 2 ** this.failures);
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('offline');
      await this.syncOnce();
      this.failures = 0;
      this.lastError = null;
    } catch (e) {
      this.failures += 1;
      this.lastError = e instanceof Error ? e.message : String(e);
    } finally {
      this.running = false;
    }
  }

  start() {
    const loop = async () => {
      await this.tick();
      this.timer = setTimeout(loop, this.delayMs);
    };
    this.stop();
    this.timer = setTimeout(loop, 0);
    if (typeof window !== 'undefined') window.addEventListener('online', this.kick);
  }

  /** Sync now (e.g. coming back online, or right after a trip ends). */
  kick = () => {
    this.failures = 0;
    void this.tick();
  };

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (typeof window !== 'undefined') window.removeEventListener('online', this.kick);
  }
}
