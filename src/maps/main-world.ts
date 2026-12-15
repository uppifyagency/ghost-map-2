// MAIN world of every Maps page, from document_start. Wraps fetch and
// XMLHttpRequest to hand the page's own `/search?tbm=map` bodies to the isolated
// world while a manual run is on. Responses always reach the page untouched.
import { initialSearchPayload } from './monitor';
import { BRIDGE_MARK, isSearchUrl, isToMain, type ToIsolated } from './wire';

/** Unknown until the isolated world says; bodies seen before that wait here, a few at most. */
let watching: boolean | null = null;
const early: string[] = [];
const EARLY_MAX = 10;

const post = (text: string): void => {
  const message: ToIsolated = { [BRIDGE_MARK]: 1, to: 'isolated', text };
  window.postMessage(message, window.location.origin);
};

const deliver = (text: string): void => {
  if (watching === true) post(text);
  else if (watching === null && early.length < EARLY_MAX) early.push(text);
};

const isSearch = (url: string): boolean => isSearchUrl(url, window.location.href);

const pageFetch = window.fetch;
window.fetch = function (this: unknown, ...args: Parameters<typeof fetch>): Promise<Response> {
  const answer = pageFetch.apply(this, args);
  if (watching !== false) {
    const [input] = args;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (isSearch(url)) {
      answer
        .then((res) => res.clone().text())
        .then(deliver)
        .catch(() => undefined);
    }
  }
  return answer;
};

const xhrUrls = new WeakMap<XMLHttpRequest, string>();
const pageOpen = XMLHttpRequest.prototype.open;
const pageSend = XMLHttpRequest.prototype.send;

XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]): void {
  xhrUrls.set(this, typeof url === 'string' ? url : url.href);
  Reflect.apply(pageOpen, this, [method, url, ...rest]);
};

XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: XMLHttpRequestBodyInit | null): void {
  const url = xhrUrls.get(this);
  if (watching !== false && url !== undefined && isSearch(url)) {
    this.addEventListener('load', () => {
      if (this.responseType === '' || this.responseType === 'text') deliver(this.responseText);
    });
  }
  pageSend.call(this, body);
};

/** The first results arrive inside the page's initial state, not over the network. */
function initialState(): void {
  const state: unknown = Reflect.get(window, 'APP_INITIALIZATION_STATE');
  const payload = initialSearchPayload(state);
  if (payload !== null) post(payload);
}

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  if (event.source !== window || !isToMain(event.data)) return;
  const was = watching;
  watching = event.data.watch;
  if (!watching) {
    early.length = 0;
    return;
  }
  if (was !== true) {
    initialState();
    for (const text of early.splice(0)) post(text);
  }
});
