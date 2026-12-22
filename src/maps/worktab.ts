// The Maps work tab: one ordinary pinned tab, opened on first use, reused, reopened
// when closed. Requests run in its content script, from the page's origin.
import type { GateResult } from '../contract';
import { refuse, type Fetched } from './classify';
import type { MapsRuntime } from './index';
import { createTransport } from './transport';
import { readView } from './view';
import { isMapsUrl, isTabAnswer, MAPS_ORIGIN, type TabAnswer, type TabRequest } from './wire';

const HOME = `${MAPS_ORIGIN}/maps`;
/** Survives a worker restart, so a new life reuses the tab instead of opening another. */
const TAB_KEY = 'gm2.mapsWorkTab';
const LOAD_TIMEOUT_MS = 30_000;
/** The tab's page has no content script to answer a message. */
const NO_SCRIPT = 'no-script';

const onMaps = (url: string | undefined): boolean => url !== undefined && url.startsWith(`${HOME}`);
const onConsent = (url: string | undefined): boolean => url !== undefined && /^https:\/\/consent\.google\.[a-z.]+\//.test(url);
const onSorry = (url: string | undefined): boolean => url !== undefined && /^https:\/\/www\.google\.[a-z.]+\/sorry\//.test(url);

async function storedTab(): Promise<chrome.tabs.Tab | null> {
  const stored: unknown = (await chrome.storage.session.get(TAB_KEY))[TAB_KEY];
  if (typeof stored !== 'number') return null;
  try {
    return await chrome.tabs.get(stored);
  } catch {
    await chrome.storage.session.remove(TAB_KEY);
    return null;
  }
}

/** Resolves once the tab finished loading, or after the timeout, or on abort. `fresh`: only a load that ends from now on counts. */
function loaded(tabId: number, signal: AbortSignal, fresh = false): Promise<chrome.tabs.Tab | null> {
  return new Promise((resolve) => {
    const done = (tab: chrome.tabs.Tab | null): void => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      signal.removeEventListener('abort', onAbort);
      resolve(tab);
    };
    const onUpdated = (id: number, _info: chrome.tabs.OnUpdatedInfo, tab: chrome.tabs.Tab): void => {
      if (id === tabId && tab.status === 'complete') done(tab);
    };
    const onAbort = (): void => done(null);
    const timer = setTimeout(() => done(null), LOAD_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(onUpdated);
    signal.addEventListener('abort', onAbort, { once: true });
    if (fresh) return;
    chrome.tabs.get(tabId).then(
      (tab) => {
        if (tab.status === 'complete') done(tab);
      },
      () => done(null),
    );
  });
}

/** True after `ms`, false as soon as `signal` aborts. Runs in the worker, whose timers are not throttled. */
function pause(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function createWorkTab(): MapsRuntime {
  let opening: Promise<chrome.tabs.Tab> | null = null;
  const ensure = (): Promise<chrome.tabs.Tab> => {
    opening ??= (async () => {
      const found = await storedTab();
      if (found !== null) return found;
      const tab = await chrome.tabs.create({ url: HOME, active: false, pinned: true });
      if (tab.id !== undefined) await chrome.storage.session.set({ [TAB_KEY]: tab.id });
      return tab;
    })().finally(() => {
      opening = null;
    });
    return opening;
  };

  /** The tab, loaded and on Maps, or the refusal that explains why not. */
  async function readyTab(signal: AbortSignal): Promise<GateResult<number>> {
    const tab = await ensure();
    if (tab.id === undefined) return refuse('network', 'work tab has no id');
    let now = await loaded(tab.id, signal);
    if (signal.aborted) return refuse('deadline', 'aborted');
    if (now === null) return refuse('network', 'work tab did not load');
    if (onConsent(now.url)) return refuse('consent', 'the work tab shows the consent page');
    if (onSorry(now.url)) return refuse('captcha', 'the work tab shows /sorry/');
    if (!onMaps(now.url)) {
      await chrome.tabs.update(tab.id, { url: HOME });
      now = await loaded(tab.id, signal);
      if (now === null || !onMaps(now.url)) return refuse('network', 'work tab is not on Maps');
    }
    return { ok: true, value: tab.id };
  }

  /**
   * A tab that loaded without network shows Chrome's error page under the Maps address, and no content
   * script runs there. Loading it again is the only way back, and it costs one page load in this request's slot.
   */
  async function reload(tabId: number, signal: AbortSignal): Promise<boolean> {
    const done = loaded(tabId, signal, true);
    try {
      await chrome.tabs.reload(tabId);
    } catch {
      return false;
    }
    const now = await done;
    return now !== null && onMaps(now.url);
  }

  async function perform(url: string, signal: AbortSignal): Promise<GateResult<Fetched>> {
    if (!isMapsUrl(url)) return refuse('parse_error', 'not a Maps URL');
    if (signal.aborted) return refuse('deadline', 'aborted');
    const ready = await readyTab(signal);
    if (!ready.ok) return ready;
    const tabId = ready.value;
    for (let reloaded = false; ; ) {
      const answer = await ask(tabId, url, signal);
      if (answer === NO_SCRIPT) {
        if (reloaded || signal.aborted || !(await reload(tabId, signal))) return refuse('network', 'the work tab has no Maps page');
        reloaded = true;
        continue;
      }
      if (!answer.ok) return answer;
      if (answer.value.ok === 'wait') {
        if (!(await pause(answer.value.waitMs, signal))) return refuse('deadline', 'aborted');
        continue;
      }
      if (!answer.value.ok) return refuse('network', answer.value.error);
      const { status, url: finalUrl, text } = answer.value;
      return { ok: true, value: { status, url: finalUrl, text } };
    }
  }

  /** One message to the tab's content script, which starts the request or says how long to wait. */
  async function ask(tabId: number, url: string, signal: AbortSignal): Promise<GateResult<TabAnswer> | typeof NO_SCRIPT> {
    const id = crypto.randomUUID();
    const request: TabRequest = { gm2maps: 'fetch', id, url };
    const aborted = new Promise<'aborted'>((resolve) => signal.addEventListener('abort', () => resolve('aborted'), { once: true }));
    let answer: unknown;
    try {
      answer = await Promise.race([chrome.tabs.sendMessage(tabId, request), aborted]);
    } catch {
      return NO_SCRIPT;
    }
    if (answer === 'aborted') {
      const abort: TabRequest = { gm2maps: 'abort', id };
      chrome.tabs.sendMessage(tabId, abort).catch(() => undefined);
      return refuse('deadline', 'aborted');
    }
    if (!isTabAnswer(answer)) return refuse('network', 'work tab answered nothing');
    return { ok: true, value: answer };
  }

  return {
    transport: createTransport(perform, Math.random),
    async showWorkTab() {
      const tab = await storedTab();
      if (tab?.id === undefined) return false;
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return true;
    },
    async closeWorkTab() {
      const tab = await storedTab();
      await chrome.storage.session.remove(TAB_KEY);
      if (tab?.id !== undefined) await chrome.tabs.remove(tab.id).catch(() => undefined);
    },
    async readView() {
      return readView((await storedTab())?.id ?? null);
    },
  };
}
