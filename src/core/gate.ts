// The only way out to the network. Every call checks, in this order: the abort
// signal, the deadline, the circuit of the host, the pace of the host. The checks
// run again after the pace wait, so a request never starts after Stop.
import type {
  Gate,
  GateResult,
  MapsTransport,
  Outcome,
  Refusal,
  ReviewsQuery,
  SearchQuery,
  Settings,
  SitePage,
  SiteTransport,
} from '../contract';

export const MAPS_HOST = 'www.google.com';

/** Consecutive failures that open a circuit. */
export const TRIP_AFTER = 3;
export const COOLDOWN_MS = 60_000;
export const COOLDOWN_CAP_MS = 15 * 60_000;
/** A half-open probe that has not reported back after this long no longer holds the host. */
export const PROBE_TTL_MS = 90_000;

const FAILURES: ReadonlySet<Outcome> = new Set<Outcome>(['network', 'deadline', 'rate_limited', 'captcha', 'consent']);

/** An open circuit kept in the ledger, so a new worker life still waits it out. */
export type Cooldown = { readonly until: number; readonly cooldown: number; readonly outcome: Outcome };

export type GateDeps = {
  readonly maps: MapsTransport;
  readonly site: SiteTransport;
  readonly now: () => number;
  /** Resolves after `ms`, or as soon as `signal` aborts. */
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly settings: () => Settings;
  /** Keeps the Maps circuit when it opens, forgets it when it closes. Awaited before the answer is returned. */
  readonly remember?: (host: string, cooldown: Cooldown | null) => Promise<void>;
};

type Circuit =
  | { readonly tag: 'closed'; readonly failures: number }
  | { readonly tag: 'open'; readonly until: number; readonly cooldown: number }
  | { readonly tag: 'half-open'; readonly probeAt: number | null; readonly cooldown: number };

/** A request deadline that the pace wait moves, and who is told about the wait. */
type Paced = { deadlineAt: number; readonly onPace: (waitMs: number) => void };

type HostState = { circuit: Circuit; generation: number; nextSlot: number };

/** What a caller holds while its request is out: the generation it started in, and whether it is the probe. */
type Ticket = { readonly host: string; readonly generation: number; readonly probe: boolean };

export type CircuitView = { readonly host: string; readonly state: Circuit['tag']; readonly generation: number };

export class CoreGate implements Gate {
  private readonly hosts = new Map<string, HostState>();

  constructor(private readonly deps: GateDeps) {}

  /** A circuit a previous worker life opened. Its cooldown runs from the time it was opened, not from now. */
  restore(host: string, kept: Cooldown): void {
    this.move(this.host(host), { tag: 'open', until: kept.until, cooldown: kept.cooldown });
  }

  circuit(host: string): CircuitView {
    const h = this.host(host);
    this.expire(h);
    return { host, state: h.circuit.tag, generation: h.generation };
  }

  site(req: Parameters<Gate['site']>[0]): Promise<GateResult<SitePage>> {
    let host: string;
    try {
      host = new URL(req.url).hostname;
    } catch {
      return Promise.resolve(refuse('parse_error', `bad url ${req.url}`));
    }
    const gap = () => Math.ceil(60_000 / Math.max(1, this.deps.settings().email.requestsPerMinute));
    const paced = { deadlineAt: req.deadlineAt, onPace: (waitMs: number) => req.onPace?.(waitMs) };
    return this.pass(host, req.signal, paced, gap, () => {
      const timeoutMs = Math.max(1, Math.min(this.deps.settings().email.timeoutMs, paced.deadlineAt - this.deps.now()));
      return this.deps.site.fetch({ url: req.url, signal: req.signal, timeoutMs });
    });
  }

  search(query: SearchQuery, signal: AbortSignal): ReturnType<MapsTransport['search']> {
    return this.pass(MAPS_HOST, signal, null, this.mapsGap, () => this.deps.maps.search(query, signal));
  }

  place(target: Parameters<MapsTransport['place']>[0], signal: AbortSignal): ReturnType<MapsTransport['place']> {
    return this.pass(MAPS_HOST, signal, null, this.mapsGap, () => this.deps.maps.place(target, signal));
  }

  reviews(query: ReviewsQuery, signal: AbortSignal): ReturnType<MapsTransport['reviews']> {
    return this.pass(MAPS_HOST, signal, null, this.mapsGap, () => this.deps.maps.reviews(query, signal));
  }

  private readonly mapsGap = (): number => this.deps.settings().maps.minGapMs;

  /** With a deadline, the wait for the pace moves it: the time we hold a request back is ours, not the request's. */
  private async pass<T>(
    host: string,
    signal: AbortSignal,
    deadline: Paced | null,
    gap: () => number,
    send: () => Promise<GateResult<T>>,
  ): Promise<GateResult<T>> {
    const first = this.check(host, signal, deadline?.deadlineAt ?? null);
    if (first !== null) return first;
    const h = this.host(host);
    const now = this.deps.now();
    const slot = Math.max(now, h.nextSlot);
    h.nextSlot = slot + gap();
    if (slot > now) {
      if (deadline !== null) {
        deadline.deadlineAt += slot - now;
        deadline.onPace(slot - now);
      }
      await this.deps.sleep(slot - now, signal);
    }
    const again = this.check(host, signal, deadline?.deadlineAt ?? null);
    if (again !== null) return again;
    const ticket = this.admit(host);
    if (ticket === null) return this.openRefusal(host);
    let result: GateResult<T>;
    try {
      result = await send();
    } catch (e) {
      result = refuse(signal.aborted ? 'deadline' : 'network', e instanceof Error ? e.message : 'transport threw');
    }
    // An aborted request says nothing about the host: Stop must not trip a circuit.
    if (signal.aborted) this.abandon(ticket);
    else {
      const was = this.circuit(host).state;
      this.report(ticket, result.ok ? 'ok' : result.outcome, result.ok ? null : result.retryAfterMs);
      if (host === MAPS_HOST) await this.keep(host, was, result.ok ? 'ok' : result.outcome);
    }
    return result;
  }

  /** Signal, deadline, circuit. Null when the request may go on. */
  private check(host: string, signal: AbortSignal, deadlineAt: number | null): GateResult<never> | null {
    if (signal.aborted) return refuse('deadline', 'aborted');
    if (deadlineAt !== null && this.deps.now() >= deadlineAt) return refuse('deadline', 'deadline passed');
    const h = this.host(host);
    this.expire(h);
    if (h.circuit.tag === 'open') return this.openRefusal(host);
    if (h.circuit.tag === 'half-open' && h.circuit.probeAt !== null) return refuse('breaker_open', `${host} probe in flight`, PROBE_TTL_MS);
    return null;
  }

  /** Takes the probe slot of a half-open circuit, or a plain ticket of a closed one. */
  private admit(host: string): Ticket | null {
    const h = this.host(host);
    this.expire(h);
    switch (h.circuit.tag) {
      case 'open':
        return null;
      case 'half-open':
        if (h.circuit.probeAt !== null) return null;
        h.circuit = { ...h.circuit, probeAt: this.deps.now() };
        return { host, generation: h.generation, probe: true };
      case 'closed':
        return { host, generation: h.generation, probe: false };
    }
  }

  private report(t: Ticket, outcome: Outcome | 'ok', retryAfterMs: number | null): void {
    const h = this.host(t.host);
    this.expire(h);
    // An answer from an older generation of the circuit says nothing about the host now.
    if (t.generation !== h.generation) return;
    const failed = outcome !== 'ok' && FAILURES.has(outcome);
    const c = h.circuit;
    switch (c.tag) {
      case 'open':
        return;
      case 'closed':
        if (!failed) {
          h.circuit = { tag: 'closed', failures: 0 };
          return;
        }
        if (c.failures + 1 >= TRIP_AFTER || outcome === 'captcha' || outcome === 'consent') this.open(h, COOLDOWN_MS, retryAfterMs);
        else h.circuit = { tag: 'closed', failures: c.failures + 1 };
        return;
      case 'half-open':
        if (!t.probe) return;
        if (failed) this.open(h, Math.min(COOLDOWN_CAP_MS, c.cooldown * 2), retryAfterMs);
        else this.move(h, { tag: 'closed', failures: 0 });
        return;
    }
  }

  /** Writes the Maps circuit to the ledger when it opens, and removes it when a probe closes it. */
  private async keep(host: string, was: Circuit['tag'], outcome: Outcome | 'ok'): Promise<void> {
    const c = this.host(host).circuit;
    const write =
      c.tag === 'open' && was !== 'open' && outcome !== 'ok' ? { until: c.until, cooldown: c.cooldown, outcome }
      : c.tag === 'closed' && was === 'half-open' ? null
      : undefined;
    if (write === undefined || this.deps.remember === undefined) return;
    await this.deps.remember(host, write).catch(() => undefined);
  }

  private abandon(t: Ticket): void {
    const h = this.host(t.host);
    if (t.probe && t.generation === h.generation && h.circuit.tag === 'half-open') h.circuit = { ...h.circuit, probeAt: null };
  }

  private open(h: HostState, cooldown: number, retryAfterMs: number | null): void {
    const wait = Math.max(cooldown, retryAfterMs ?? 0);
    this.move(h, { tag: 'open', until: this.deps.now() + wait, cooldown });
  }

  private move(h: HostState, next: Circuit): void {
    h.circuit = next;
    h.generation++;
  }

  /** Time-driven transitions: open to half-open when the cooldown ends, and an abandoned probe frees the host. */
  private expire(h: HostState): void {
    const now = this.deps.now();
    const c = h.circuit;
    if (c.tag === 'open' && now >= c.until) this.move(h, { tag: 'half-open', probeAt: null, cooldown: c.cooldown });
    else if (c.tag === 'half-open' && c.probeAt !== null && now - c.probeAt >= PROBE_TTL_MS) {
      this.move(h, { tag: 'half-open', probeAt: null, cooldown: c.cooldown });
    }
  }

  private openRefusal(host: string): GateResult<never> {
    const c = this.host(host).circuit;
    const left = c.tag === 'open' ? c.until - this.deps.now() : PROBE_TTL_MS;
    return refuse('breaker_open', `${host} circuit ${c.tag}`, Math.max(0, left));
  }

  private host(name: string): HostState {
    let h = this.hosts.get(name);
    if (h === undefined) {
      h = { circuit: { tag: 'closed', failures: 0 }, generation: 0, nextSlot: 0 };
      this.hosts.set(name, h);
    }
    return h;
  }
}

function refuse(outcome: Refusal['outcome'], detail: string, retryAfterMs: number | null = null): GateResult<never> {
  return { ok: false, outcome, detail, retryAfterMs };
}
