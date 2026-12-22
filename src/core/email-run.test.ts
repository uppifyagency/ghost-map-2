// An email run always ends, and never loses the sites it has not visited yet.
// Real ledger, engine, gate and email handler. Only the wire and the clock are fake.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Command, type CommandResult, type GateResult, type Refusal, type RunId, type SitePage, type Snapshot } from '../contract';
import { siteEmailHandler } from '../email/handler';
import { openCore, type Core } from './index';
import { FakeTime, flush, jsonBackup, nullExporter, testHandlers } from './test-kit';

type Answer = GateResult<SitePage>;
type Site = (url: string) => Answer;

let dbs = 0;

class World {
  readonly time = new FakeTime();
  readonly asked: { readonly at: number; readonly url: string }[] = [];
  core!: Core;
  constructor(
    public site: Site,
    private readonly latencyMs = 100,
  ) {}

  async open(email: Partial<typeof DEFAULT_SETTINGS.email> = {}): Promise<this> {
    const scope = this.time.scope();
    this.core = await openCore({
      indexedDB: new IDBFactory(),
      keyRange: IDBKeyRange,
      dbName: `email-run-${++dbs}`,
      handlers: testHandlers({ 'site-email': siteEmailHandler }),
      maps: {
        search: async () => noMaps,
        place: async () => noMaps,
        reviews: async () => noMaps,
      },
      site: {
        fetch: ({ url, signal }) => {
          this.asked.push({ at: this.time.now(), url });
          return new Promise<Answer>((resolve) => {
            const cancel = scope.later(this.latencyMs, () => resolve(this.site(url)));
            signal.addEventListener('abort', () => (cancel(), resolve(refused('deadline'))), { once: true });
          });
        },
      },
      clock: this.time,
      scheduler: scope,
      exporter: nullExporter,
      backup: jsonBackup,
      geocode: async () => null,
      openMapsTab: async () => true,
      readMapView: async () => ({ tag: 'no-maps-tab' }),
    });
    await this.cmd({ type: 'save-settings', settings: { ...DEFAULT_SETTINGS, email: { ...DEFAULT_SETTINGS.email, ...email } } });
    return this;
  }

  async cmd<T extends Command['type']>(command: Extract<Command, { type: T }>): Promise<CommandResult[T]> {
    const reply = await this.core.commands.handle(command);
    if (!reply.ok) throw new Error(`${command.type}: ${reply.error.message}`);
    return reply.value;
  }

  async run(ms: number, step = 1_000): Promise<void> {
    for (let t = 0; t < ms; t += step) {
      await this.time.advance(step);
      await flush();
    }
    await this.core.engine.settled();
    await flush();
  }

  snapshot(): Promise<Snapshot> {
    return this.cmd({ type: 'snapshot' });
  }

  async runStatus(id: RunId): Promise<string | undefined> {
    return (await this.snapshot()).runs.find((r) => r.run.id === id)?.run.status;
  }

  import(hosts: readonly string[]): Promise<unknown> {
    return this.cmd({ type: 'import-websites', fileName: 'sites.csv', hosts: [...hosts] });
  }

  async email(scope: 'pending' | 'retry-failed'): Promise<RunId> {
    return (await this.cmd({ type: 'start-run', config: { kind: 'email', scope } })).runId;
  }
}

const noMaps: { readonly ok: false } & Refusal = { ok: false, outcome: 'network', retryAfterMs: null, detail: 'no Maps in this test' };
const refused = (outcome: Refusal['outcome'], retryAfterMs: number | null = null): Answer => ({ ok: false, outcome, retryAfterMs, detail: 'test' });
const page = (url: string, body: string): Answer => ({ ok: true, value: { url, finalUrl: url, status: 200, body } });
const host = (url: string): string => new URL(url).hostname;
/** A site whose home page carries its own address, and nothing else. */
const homeWithAddress: Site = (url) =>
  new URL(url).pathname === '/' ? page(url, `<html><body><a href="mailto:info@${host(url)}">write to us</a></body></html>`) : refused('not_found');

describe('a business site that never answers', () => {
  it.each(['network', 'deadline', 'rate_limited'] as const)('spends its attempts on %s and the run ends, retryable', async (outcome) => {
    const w = await new World((url) => (host(url) === 'dead.test' ? refused(outcome) : homeWithAddress(url))).open();
    await w.import(['alive.test', 'dead.test']);
    const id = await w.email('pending');

    await w.run(2 * 3600_000, 5_000);

    const s = await w.snapshot();
    expect(await w.runStatus(id)).toBe('done');
    expect(s.totals.withEmail).toBe(1);
    expect(s.totals.emailRetryable).toBe(1);
    const before = w.asked.length;
    await w.run(3600_000, 60_000);
    expect(w.asked.length).toBe(before);

    const retry = await w.email('retry-failed');
    expect((await w.snapshot()).runs.find((r) => r.run.id === retry)?.run.status).toBe('running');
  });

  it('is visited again when it comes back, through a retry run', async () => {
    let up = false;
    const w = await new World((url) => (up ? homeWithAddress(url) : refused('network'))).open();
    await w.import(['back.test']);
    await w.email('pending');
    await w.run(2 * 3600_000, 5_000);
    expect((await w.snapshot()).totals.emailRetryable).toBe(1);

    up = true;
    const id = await w.email('retry-failed');
    await w.run(10 * 60_000);
    expect(await w.runStatus(id)).toBe('done');
    expect((await w.snapshot()).totals).toMatchObject({ withEmail: 1, emailRetryable: 0 });
  });
});

describe('a low pace', () => {
  it.each([2, 5, 10, 20, 60])('still reads every site at %i requests per minute', async (requestsPerMinute) => {
    const w = await new World(homeWithAddress, 300).open({ requestsPerMinute });
    await w.import(['a.test', 'b.test', 'c.test']);
    const id = await w.email('pending');

    await w.run(20 * 60_000, 500);

    expect(await w.runStatus(id)).toBe('done');
    expect((await w.snapshot()).totals).toMatchObject({ withEmail: 3, emailFailed: 0, emailRetryable: 0 });
  });

  it('reads the contact page too at 2 requests per minute', async () => {
    const w = await new World((url) => {
      const path = new URL(url).pathname;
      if (path === '/') return page(url, '<html><body><a href="/contatti">Contatti</a></body></html>');
      if (path === '/contatti') return page(url, `<html><body><a href="mailto:info@${host(url)}">write to us</a></body></html>`);
      return refused('not_found');
    }, 300).open({ requestsPerMinute: 2 });
    await w.import(['contact-page.test']);
    const id = await w.email('pending');

    await w.run(20 * 60_000, 500);

    expect(await w.runStatus(id)).toBe('done');
    expect((await w.snapshot()).totals).toMatchObject({ withEmail: 1, emailFailed: 0 });
  });

  it('still ends the visit of a site that never answers', async () => {
    const w = await new World(homeWithAddress, 3600_000).open({ requestsPerMinute: 2 });
    await w.import(['hangs.test']);
    const id = await w.email('pending');

    await w.run(30 * 60_000, 1_000);

    expect(await w.runStatus(id)).toBe('done');
    expect((await w.snapshot()).totals).toMatchObject({ emailPending: 0, emailRetryable: 1 });
    const visits = w.asked.map((a) => a.at - w.asked[0]!.at);
    expect(visits.every((at, i) => i === 0 || at - visits[i - 1]! >= 45_000)).toBe(true);
  });
});

describe('Stop during a retry run', () => {
  it('leaves the sites it did not visit retryable', async () => {
    let up = false;
    const w = await new World((url) => (up ? homeWithAddress(url) : refused('html')), 300).open({ concurrency: 1 });
    const hosts = Array.from({ length: 10 }, (_, i) => `s${i}.test`);
    await w.import(hosts);
    await w.email('pending');
    await w.run(30 * 60_000);
    expect((await w.snapshot()).totals.emailRetryable).toBe(10);

    up = true;
    const id = await w.email('retry-failed');
    await w.run(6_000, 500);
    await w.cmd({ type: 'stop-run', runId: id });
    const stopped = (await w.snapshot()).totals;
    expect(stopped.withEmail).toBeGreaterThan(0);
    expect(stopped.withEmail).toBeLessThan(10);
    expect(stopped.emailRetryable).toBe(10 - stopped.withEmail);
    expect(stopped.emailPending).toBe(0);

    const again = await w.email('retry-failed');
    await w.run(30 * 60_000);
    expect(await w.runStatus(again)).toBe('done');
    expect((await w.snapshot()).totals).toMatchObject({ withEmail: 10, emailRetryable: 0 });
  });
});
