// The work tab and its content script, wired through a fake `chrome`, with real timing:
// what is observed is when `fetch` is really called in the tab.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapsRuntime } from './index';
import { DEFAULT_MAPS_LOCALE, type SearchQuery } from '../contract';
import { seeded } from './fixtures';
import { MIN_DEPARTURE_GAP_MS } from './pace';

type Listener = (message: unknown, sender: unknown, sendResponse: (answer: unknown) => void) => boolean | undefined;

/** How long the tab takes to hand a message to the content script: long while Maps is still starting. */
let deliveryMs: (n: number) => number = () => 10;
let listeners: Listener[] = [];
const departures: number[] = [];
const session = new Map<string, unknown>();
const local = new Map<string, unknown>();

function area(store: Map<string, unknown>) {
  return {
    get: async (key: string) => (store.has(key) ? { [key]: store.get(key) } : {}),
    set: async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) store.set(k, v);
    },
    remove: async (key: string) => {
      store.delete(key);
    },
  };
}

const tab = { id: 7, windowId: 1, status: 'complete', url: 'https://www.google.com/maps' };
let delivered = 0;

const fakeChrome = {
  runtime: {
    onMessage: { addListener: (l: Listener) => listeners.push(l) },
    connect: () => ({ onMessage: { addListener: () => undefined }, onDisconnect: { addListener: () => undefined } }),
    sendMessage: async () => ({ ok: false }),
  },
  tabs: {
    create: async () => tab,
    get: async () => tab,
    update: async () => tab,
    onUpdated: { addListener: () => undefined, removeListener: () => undefined },
    sendMessage: (_tabId: number, message: unknown) =>
      new Promise((resolve) => {
        setTimeout(() => {
          for (const l of listeners) if (l(message, {}, resolve) === true) return;
          resolve(undefined);
        }, deliveryMs(delivered++));
      }),
  },
  storage: { session: area(session), local: area(local) },
};

async function contentScript(): Promise<void> {
  vi.resetModules();
  listeners = [];
  await import('./content');
}

async function workerLife(): Promise<MapsRuntime> {
  vi.resetModules();
  return (await import('./worktab')).createWorkTab();
}

const query: SearchQuery = { keyword: 'idraulico', center: { lat: 44.6471, lon: 10.9252 }, zoom: 14, cursor: null, locale: DEFAULT_MAPS_LOCALE };

/** Sends one search at `at` (ms from the start) and lets it run to its answer. */
function sendAt(runtime: MapsRuntime, at: number): Promise<unknown> {
  return new Promise((resolve) => {
    setTimeout(() => resolve(runtime.transport.search(query, new AbortController().signal)), at);
  });
}

const gaps = (times: readonly number[]): number[] => times.slice(1).map((t, i) => t - (times[i] ?? t));

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  // 0.5 draws the shortest wait above the floor that has no long pause: 165 ms.
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  vi.stubGlobal('chrome', fakeChrome);
  vi.stubGlobal('window', { addEventListener: () => undefined, postMessage: () => undefined, location: { origin: 'https://www.google.com' } });
  vi.stubGlobal('fetch', async (url: string) => {
    departures.push(Date.now());
    await new Promise((r) => setTimeout(r, 200));
    return { status: 200, url, text: async () => ')]}\'\n[]' };
  });
  departures.length = 0;
  session.clear();
  local.clear();
  delivered = 0;
  deliveryMs = () => 10;
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('requests leaving the work tab', () => {
  it('stay 1.5 s apart when the first message reaches a busy, just-opened tab late (live run, 194 ms)', async () => {
    await contentScript();
    const worker = await workerLife();
    deliveryMs = (n) => (n === 0 ? 1_300 : 10);
    const both = Promise.all([sendAt(worker, 0), sendAt(worker, MIN_DEPARTURE_GAP_MS)]);
    await vi.advanceTimersByTimeAsync(10_000);
    await both;
    expect(departures).toHaveLength(2);
    expect(Math.min(...gaps(departures))).toBeGreaterThanOrEqual(MIN_DEPARTURE_GAP_MS);
  });

  it('stay 1.5 s apart when the worker dies while its message waits in a busy tab', async () => {
    await contentScript();
    const first = await workerLife();
    deliveryMs = (n) => (n === 0 ? 1_300 : 10);
    const one = sendAt(first, 0);
    await vi.advanceTimersByTimeAsync(300);
    const second = await workerLife();
    const two = sendAt(second, MIN_DEPARTURE_GAP_MS - 300);
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([one, two]);
    expect(departures).toHaveLength(2);
    expect(Math.min(...gaps(departures))).toBeGreaterThanOrEqual(MIN_DEPARTURE_GAP_MS);
  });

  it('stay 1.5 s apart when the work tab reloads between two requests', async () => {
    await contentScript();
    const worker = await workerLife();
    const one = sendAt(worker, 0);
    await vi.advanceTimersByTimeAsync(300);
    await contentScript();
    const two = sendAt(worker, 0);
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([one, two]);
    expect(departures).toHaveLength(2);
    expect(Math.min(...gaps(departures))).toBeGreaterThanOrEqual(MIN_DEPARTURE_GAP_MS);
  });

  it('on 100 searches sent at once, leave at least 1.5 s apart and at varying intervals', async () => {
    vi.spyOn(Math, 'random').mockImplementation(seeded(42));
    await contentScript();
    const worker = await workerLife();
    const all = Promise.all(Array.from({ length: 100 }, () => sendAt(worker, 0)));
    await vi.advanceTimersByTimeAsync(100 * 8_000);
    await all;
    expect(departures).toHaveLength(100);
    const spaced = gaps(departures);
    expect(Math.min(...spaced)).toBeGreaterThanOrEqual(MIN_DEPARTURE_GAP_MS);
    expect(new Set(spaced).size).toBeGreaterThan(50);
  });

  it('add no wait when the previous request left long ago', async () => {
    await contentScript();
    const worker = await workerLife();
    const both = Promise.all([sendAt(worker, 0), sendAt(worker, 5_000)]);
    await vi.advanceTimersByTimeAsync(10_000);
    await both;
    expect(departures.map((t) => t - 1_000_000)).toEqual([10, 5_010]);
  });
});
