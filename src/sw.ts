// The service worker: opens the core on the real IndexedDB, answers Envelopes,
// tells connected ports about every commit, and keeps itself alive while a run runs.
import { PORT_NAME, TRANSFER_PORT_NAME, type Changed, type CommandError, type Reply } from './contract';
import { openCore, restoreBatchHandler, type Core } from './core';
import { siteEmailHandler } from './email/handler';
import { backupReader, exporter } from './export';
import { createGeocoder, createMapsRuntime, mapsHandlers } from './maps';
import { parseEnvelope, senderRefusal } from './shell/envelope';
import { TICK_ALARM, createLifecycle } from './shell/lifecycle';
import { createSiteTransport } from './shell/site';
import { acceptTransfer, answer } from './shell/transfer';

const DB_NAME = 'gm2';
const GEOCODE_TIMEOUT_MS = 10_000;

const ports = new Set<chrome.runtime.Port>();
const maps = createMapsRuntime();

let opening: Promise<Core> | null = null;
/** The core of this worker life. Every entry point awaits it, so it opens once per life. */
export const core = (): Promise<Core> => (opening ??= open());

const lifecycle = createLifecycle({
  liveness: async () => (await core()).ledger.liveRuns(),
  alarms: chrome.alarms,
  heartbeat: () => chrome.runtime.getPlatformInfo(),
  idle: () => maps.closeWorkTab(),
});

async function open(): Promise<Core> {
  const c = await openCore({
    indexedDB,
    keyRange: IDBKeyRange,
    dbName: DB_NAME,
    handlers: { ...mapsHandlers, 'site-email': siteEmailHandler, 'restore-batch': restoreBatchHandler },
    maps: maps.transport,
    site: createSiteTransport(),
    clock: { now: () => Date.now() },
    scheduler: {
      later: (ms, fn) => {
        const handle = setTimeout(fn, ms);
        return () => clearTimeout(handle);
      },
    },
    exporter,
    backup: backupReader,
    geocode: createGeocoder(fetchText),
    openMapsTab: () => maps.showWorkTab(),
    readMapView: () => maps.readView(),
    storage: async () => {
      const e = await navigator.storage.estimate();
      return { usedBytes: e.usage ?? 0, quotaBytes: e.quota ?? 0 };
    },
  });
  c.subscribe((change) => {
    const notice: Changed = { type: 'changed', seq: change.seq, epoch: change.epoch };
    for (const port of ports) port.postMessage(notice);
    void lifecycle.sync();
  });
  void lifecycle.sync();
  return c;
}

/** The geocoder's way out: no cookies, a timeout, null for anything but a 2xx. */
async function fetchText(url: string, signal: AbortSignal): Promise<string | null> {
  const res = await fetch(url, { credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(GEOCODE_TIMEOUT_MS)]) });
  return res.ok ? res.text() : null;
}

const failure = (code: CommandError['code'], message: string): Reply<never> => ({ ok: false, error: { code, message } });

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse: (reply: Reply<unknown>) => void) => {
  const parsed = parseEnvelope(raw);
  if (!parsed.ok) {
    sendResponse(failure('invalid', parsed.message));
    return false;
  }
  const command = parsed.envelope.command;
  const refusal = senderRefusal(sender, command, chrome.runtime.id);
  if (refusal !== null) {
    sendResponse(failure('invalid', refusal));
    return false;
  }
  core()
    .then((c) => c.commands.handle(command))
    .then(answer(sendResponse), (e: unknown) => answer(sendResponse)(failure('internal', e instanceof Error ? e.message : String(e))));
  return true;
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === TRANSFER_PORT_NAME) return acceptTransfer(port, chrome.runtime.id, () => core().then((c) => c.commands));
  if (port.name !== PORT_NAME) return;
  const sender = port.sender ?? {};
  if (senderRefusal(sender, { type: 'watch-state' }, chrome.runtime.id) !== null) {
    port.disconnect();
    return;
  }
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
  void core();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== TICK_ALARM) return;
  void core().then((c) => {
    void c.engine.tick();
    return lifecycle.sync();
  });
});

chrome.runtime.onStartup.addListener(() => void core());
chrome.runtime.onInstalled.addListener(() => void core());

void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
void core();
