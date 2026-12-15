// Isolated world of every Maps page. Two jobs: perform the work tab's requests
// from the page's origin, and, while a manual run is on, report the places the
// user's own browsing loads.
import { PORT_NAME, type Command, type Envelope, type PlacePatch, type Reply } from '../contract';
import { Outbox, sightingsOf, type Watch } from './monitor';
import { departureWait, nextDepartureAt } from './pace';
import { BRIDGE_MARK, isMapsUrl, isTabRequest, isToIsolated, type TabAnswer, type ToMain } from './wire';

// ---- work tab requests -------------------------------------------------------

const inFlight = new Map<string, AbortController>();

/**
 * When the next request may leave: the floor plus a random wait, drawn when the previous one
 * left. Kept here, where requests leave, so that a message the busy tab delivers late, a worker
 * restart, or a reload of the tab cannot shorten the gap. In storage too, for the next page of the tab.
 */
const NEXT_DEPARTURE_KEY = 'gm2.mapsNextDeparture';
let nextAt: number | null = null;
const restored = chrome.storage.local.get(NEXT_DEPARTURE_KEY).then(
  (items) => {
    const stored: unknown = items[NEXT_DEPARTURE_KEY];
    if (typeof stored === 'number' && (nextAt === null || stored > nextAt)) nextAt = stored;
  },
  () => undefined,
);

async function performFetch(id: string, url: string): Promise<TabAnswer> {
  if (!isMapsUrl(url)) return { ok: false, error: 'not a Maps URL' };
  await restored;
  const now = Date.now();
  const waitMs = departureWait(nextAt, now);
  if (waitMs > 0) return { ok: 'wait', waitMs };
  nextAt = nextDepartureAt(now, Math.random);
  void chrome.storage.local.set({ [NEXT_DEPARTURE_KEY]: nextAt }).catch(() => undefined);
  const controller = new AbortController();
  inFlight.set(id, controller);
  try {
    const res = await fetch(url, { credentials: 'include', signal: controller.signal });
    return { ok: true, status: res.status, url: res.url, text: await res.text() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'fetch failed' };
  } finally {
    inFlight.delete(id);
  }
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse: (answer: TabAnswer) => void) => {
  if (!isTabRequest(message)) return false;
  if (message.gm2maps === 'abort') {
    inFlight.get(message.id)?.abort();
    return false;
  }
  void performFetch(message.id, message.url).then(sendResponse);
  return true;
});

// ---- manual monitoring -------------------------------------------------------

function ask<T>(command: Command): Promise<Reply<T> | null> {
  const envelope: Envelope = { gm2: 1, command };
  return chrome.runtime.sendMessage<Envelope, Reply<T>>(envelope).catch(() => null);
}

let watch: Watch | null = null;

const outbox = new Outbox(async (w: Watch, places: readonly PlacePatch[]) => {
  const reply = await ask<{ accepted: number }>({ type: 'sightings', epoch: w.epoch, runId: w.runId, places });
  return reply?.ok === true;
});

const tellMain = (on: boolean): void => {
  const message: ToMain = { [BRIDGE_MARK]: 1, to: 'main', watch: on };
  window.postMessage(message, window.location.origin);
};

async function refresh(): Promise<void> {
  const reply = await ask<{ epoch: Watch['epoch']; runId: Watch['runId'] | null }>({ type: 'watch-state' });
  if (reply === null || !reply.ok) return;
  const { epoch, runId } = reply.value;
  watch = runId === null ? null : { epoch, runId };
  tellMain(watch !== null);
  await outbox.flush(watch);
}

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (event.source !== window || !isToIsolated(event.data) || watch === null) return;
  outbox.add(sightingsOf(event.data.text));
  void outbox.flush(watch);
});

function listen(): void {
  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connect({ name: PORT_NAME });
  } catch {
    return;
  }
  port.onMessage.addListener((m: unknown) => {
    if (typeof m === 'object' && m !== null && 'type' in m && m.type === 'changed') void refresh();
  });
  // The worker went away: ask again when it is back.
  port.onDisconnect.addListener(() => setTimeout(() => {
    listen();
    void refresh();
  }, 2_000));
}

listen();
void refresh();
