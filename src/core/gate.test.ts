import { describe, expect, it } from 'vitest';
import { DEFAULT_MAPS_LOCALE, DEFAULT_SETTINGS, type GateResult, type SitePage } from '../contract';
import { COOLDOWN_MS, CoreGate, PROBE_TTL_MS, TRIP_AFTER } from './gate';
import { sleeper } from './index';
import { FakeTime, Wire, flush, refusal } from './test-kit';

function setup(minGapMs = 0) {
  const time = new FakeTime();
  const wire = new Wire();
  const settings = { ...DEFAULT_SETTINGS, maps: { ...DEFAULT_SETTINGS.maps, minGapMs, concurrency: 4 }, email: { ...DEFAULT_SETTINGS.email, requestsPerMinute: Number.POSITIVE_INFINITY } };
  const gate = new CoreGate({ maps: wire.maps, site: wire.site, now: () => time.now(), sleep: sleeper(time.scope()), settings: () => settings });
  const site = (signal = new AbortController().signal, deadlineAt = time.now() + 60_000): Promise<GateResult<SitePage>> =>
    gate.site({ url: 'https://shop.example.it/contatti', signal, deadlineAt });
  return { time, wire, gate, site };
}

const HOST = 'shop.example.it';

async function trip(t: ReturnType<typeof setup>): Promise<void> {
  for (let i = 0; i < TRIP_AFTER; i++) {
    const p = t.site();
    await flush();
    t.wire.open[t.wire.open.length - 1]?.settle(refusal('network'));
    await p;
  }
}

describe('gate', () => {
  it('starts no request after abort', async () => {
    const t = setup();
    const c = new AbortController();
    c.abort();
    const r = await t.site(c.signal);
    expect(r.ok).toBe(false);
    expect(t.wire.started.length).toBe(0);
  });

  it('starts no request after the deadline, also when the deadline passes during the pace wait', async () => {
    const t = setup(10_000);
    expect((await t.site(undefined, t.time.now())).ok).toBe(false);
    const s1 = t.gate.search({ keyword: 'a', center: { lat: 0, lon: 0 }, zoom: 14, cursor: null, locale: DEFAULT_MAPS_LOCALE }, new AbortController().signal);
    const c = new AbortController();
    const s2 = t.gate.search({ keyword: 'b', center: { lat: 0, lon: 0 }, zoom: 14, cursor: null, locale: DEFAULT_MAPS_LOCALE }, c.signal);
    await flush();
    expect(t.wire.started.length).toBe(1);
    c.abort();
    await t.time.advance(20_000);
    expect(await s2).toMatchObject({ ok: false });
    expect(t.wire.started.length).toBe(1);
    t.wire.open[0]?.settle({ ok: true, next: null });
    expect((await s1).ok).toBe(true);
  });

  it('paces requests to one host', async () => {
    const t = setup(1_500);
    const q = { keyword: 'a', center: { lat: 0, lon: 0 }, zoom: 14, cursor: null, locale: DEFAULT_MAPS_LOCALE };
    void t.gate.search(q, new AbortController().signal);
    void t.gate.search(q, new AbortController().signal);
    await flush();
    expect(t.wire.started.length).toBe(1);
    await t.time.advance(1_499);
    expect(t.wire.started.length).toBe(1);
    await t.time.advance(1);
    expect(t.wire.started.length).toBe(2);
  });

  it('starts no request while the circuit is open, then lets one probe through', async () => {
    const t = setup();
    await trip(t);
    expect(t.gate.circuit(HOST).state).toBe('open');
    const n = t.wire.started.length;
    expect(await t.site()).toMatchObject({ ok: false, outcome: 'breaker_open' });
    expect(t.wire.started.length).toBe(n);

    await t.time.advance(COOLDOWN_MS);
    const probe = t.site();
    await flush();
    expect(t.wire.started.length).toBe(n + 1);
    expect(await t.site()).toMatchObject({ ok: false, outcome: 'breaker_open' });
    expect(t.wire.started.length).toBe(n + 1);
    t.wire.open[0]?.settle({ ok: true, next: null });
    expect((await probe).ok).toBe(true);
    expect(t.gate.circuit(HOST).state).toBe('closed');
  });

  it('a late success from before the circuit opened does not close it', async () => {
    const t = setup();
    const early = t.site();
    await flush();
    const slow = t.wire.open[0];
    await trip(t);
    expect(t.gate.circuit(HOST).state).toBe('open');
    slow?.settle({ ok: true, next: null });
    expect((await early).ok).toBe(true);
    expect(t.gate.circuit(HOST).state).toBe('open');
  });

  it('a late success that lands while the probe is out does not close the circuit either', async () => {
    const t = setup();
    const early = t.site();
    await flush();
    const slow = t.wire.open[0];
    await trip(t);
    await t.time.advance(COOLDOWN_MS);
    void t.site();
    await flush();
    slow?.settle({ ok: true, next: null });
    await early;
    expect(t.gate.circuit(HOST).state).toBe('half-open');
    expect(await t.site()).toMatchObject({ ok: false, outcome: 'breaker_open' });
  });

  it('an abandoned probe does not wedge the host', async () => {
    const t = setup();
    await trip(t);
    await t.time.advance(COOLDOWN_MS);
    void t.site();
    await flush();
    const n = t.wire.started.length;
    expect(await t.site()).toMatchObject({ ok: false, outcome: 'breaker_open' });
    await t.time.advance(PROBE_TTL_MS);
    const second = t.site();
    await flush();
    expect(t.wire.started.length).toBe(n + 1);
    t.wire.open[t.wire.open.length - 1]?.settle({ ok: true, next: null });
    expect((await second).ok).toBe(true);
    expect(t.gate.circuit(HOST).state).toBe('closed');
  });

  it('an aborted request does not count as a failure of the host', async () => {
    const t = setup();
    for (let i = 0; i < TRIP_AFTER + 2; i++) {
      const c = new AbortController();
      const p = t.site(c.signal);
      await flush();
      c.abort();
      await p;
    }
    expect(t.gate.circuit(HOST).state).toBe('closed');
  });
});
