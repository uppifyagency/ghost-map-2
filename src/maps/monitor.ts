// Manual monitoring, without chrome.*: what the page saw, and what waits to be sent.
import type { Epoch, PlacePatch, RunId } from '../contract';
import { parseDetail, parseSearch } from './parse';

/** The places of a search body the page loaded, or the one place of a place page. Anything else says nothing. */
export function sightingsOf(text: string): readonly PlacePatch[] {
  const list = parseSearch(text);
  if (list.ok) return list.value;
  const one = parseDetail(text);
  return one.ok ? [one.value] : [];
}

export type Watch = { readonly epoch: Epoch; readonly runId: RunId };

/**
 * Batches the page saw while a manual run is on. A batch leaves only with a
 * watch to stamp it, and comes back when the worker refuses it, to be sent again
 * after the next `watch-state`.
 */
export class Outbox {
  private batches: (readonly PlacePatch[])[] = [];
  private owner: Watch | null = null;
  private sending = false;

  constructor(
    private readonly send: (watch: Watch, places: readonly PlacePatch[]) => Promise<boolean>,
    private readonly cap = 50,
  ) {}

  get size(): number {
    return this.batches.length;
  }

  add(places: readonly PlacePatch[]): void {
    if (places.length === 0) return;
    this.batches.push(places);
    if (this.batches.length > this.cap) this.batches.shift();
  }

  /** Sends what waits, in order. Stops at the first refusal and keeps that batch and the rest. */
  async flush(watch: Watch | null): Promise<void> {
    if (watch === null || (this.owner !== null && (this.owner.epoch !== watch.epoch || this.owner.runId !== watch.runId))) {
      this.batches = [];
      this.sending = false;
    }
    this.owner = watch;
    if (watch === null || this.sending) return;
    const queue = this.batches;
    this.sending = true;
    try {
      while (queue === this.batches && queue.length > 0) {
        const batch = this.batches[0];
        if (batch === undefined) break;
        let accepted = false;
        try {
          accepted = await this.send(watch, batch);
        } catch {
          accepted = false;
        }
        if (!accepted || queue !== this.batches) return;
        if (queue[0] === batch) queue.shift();
      }
    } finally {
      if (queue === this.batches) this.sending = false;
    }
  }
}

/**
 * The search payload inside `window.APP_INITIALIZATION_STATE`: the longest
 * `)]}'` string, found with a bounded walk (ported from ghost-map-pro
 * content/gmb/maps-state-watcher.js findJspbPayload).
 */
export function initialSearchPayload(state: unknown, budget = 200_000): string | null {
  let best: string | null = null;
  let visited = 0;
  const seen = new WeakSet<object>();
  const walk = (node: unknown, depth: number): void => {
    if (++visited > budget || depth > 20) return;
    if (typeof node === 'string') {
      if (node.length > 1000 && node.startsWith(")]}'") && (best === null || node.length > best.length)) best = node;
      return;
    }
    if (typeof node !== 'object' || node === null || seen.has(node)) return;
    seen.add(node);
    for (const child of Array.isArray(node) ? node : Object.values(node)) walk(child, depth + 1);
  };
  walk(state, 0);
  return best;
}
