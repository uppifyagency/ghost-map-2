// MAIN starts before the isolated script. Only requests started and completed
// during the same confirmed Watch interval may contribute a body.
import { initialSearchPayload } from './monitor';
import { BRIDGE_MARK, isSearchUrl, isToMain, type ToIsolated } from './wire';

let active: number | null = null;
let bridge: MessagePort | null = null;

function deliver(interval: number, text: string): void {
  if (active !== interval) return;
  const message: ToIsolated = { interval, text };
  bridge?.postMessage(message);
}

const isSearch = (url: string): boolean => isSearchUrl(url, window.location.href);

const pageFetch = window.fetch;
window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
  const interval = active;
  const answer = pageFetch.apply(this, args);
  if (interval !== null) {
    const [input] = args;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (isSearch(url)) {
      void answer.then(async (res) => {
        if (active === interval && isSearch(res.url)) deliver(interval, await res.clone().text());
      }).catch(() => undefined);
    }
  }
  return answer;
};

const pageSend = XMLHttpRequest.prototype.send;
XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: XMLHttpRequestBodyInit | null): void {
  const interval = active;
  if (interval !== null) {
    this.addEventListener('loadend', () => {
      if (active === interval && isSearch(this.responseURL) && (this.responseType === '' || this.responseType === 'text')) {
        deliver(interval, this.responseText);
      }
    }, { once: true });
  }
  pageSend.call(this, body);
};

// Only the initial handoff uses the window. No run identifiers or bodies on
// window messages. The page world remains untrusted.
window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const port = event.ports[0];
  if (bridge !== null || event.source !== window || event.data !== BRIDGE_MARK || !port) return;
  bridge = port;
  let first = true;
  port.start();
  port.onmessage = (update: MessageEvent<unknown>) => {
    active = isToMain(update.data) ? update.data.interval : null;
    const initial = first;
    first = false;
    if (initial && active !== null) {
      const payload = initialSearchPayload(Reflect.get(window, 'APP_INITIALIZATION_STATE'));
      if (payload !== null) deliver(active, payload);
    }
  };
});
