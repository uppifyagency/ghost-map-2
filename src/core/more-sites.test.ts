// An email run reaches more websites: www-only hosts, saved pages that are gone, slow sites,
// and sites the user asks again on purpose. Real ledger, engine, gate and email handler.
// Only the wire and the clock are fake.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Command, type CommandResult, type GateResult, type PlacePatch, type Refusal, type RunConfig, type RunId, type SitePage, type Snapshot } from '../contract';
import { siteEmailHandler } from '../email/handler';
import { openCore, type Core } from './index';
import { FakeTime, flush, jsonBackup, nullExporter, testHandlers } from './test-kit';

type Answer = GateResult<SitePage>;
type Site = (url: string) => Answer;
type EmailScope = Extract<RunConfig, { kind: 'email' }>['scope'];

let dbs = 0;

class World {
  readonly time = new FakeTime();
  readonly asked: string[] = [];
  core!: Core;
  constructor(
    public site: Site,
    private readonly latencyMs = 100,
  ) {}

  async open(): Promise<this> {
    const scope = this.time.scope();
    this.core = await openCore({
      indexedDB: new IDBFactory(),
      keyRange: IDBKeyRange,
      dbName: `more-sites-${++dbs}`,
      handlers: testHandlers({ 'site-email': siteEmailHandler }),
      maps: { search: async () => noMaps, place: async () => noMaps, reviews: async () => noMaps },
      site: {
        fetch: ({ url, signal }) => {
          this.asked.push(url);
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
    await this.cmd({ type: 'save-settings', settings: DEFAULT_SETTINGS });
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

  import(hosts: readonly string[]): Promise<CommandResult['import-websites']> {
    return this.cmd({ type: 'import-websites', fileName: 'sites.csv', hosts: [...hosts] });
  }

  /** Places saved with a website, as a Maps search would leave them. */
  async save(places: readonly PlacePatch[]): Promise<void> {
    await this.cmd({ type: 'restore-backup', fileName: 'b.jsonl', text: JSON.stringify({ places }) });
    await this.run(5_000);
  }

  async email(scope: EmailScope, ms = 20 * 60_000): Promise<RunId> {
    const { runId } = await this.cmd({ type: 'start-run', config: { kind: 'email', scope } });
    await this.run(ms);
    return runId;
  }

  async emailsOf(key: string): Promise<readonly string[] | null> {
    return (await this.core.ledger.place(key as PlacePatch['key']))?.emails ?? null;
  }

  paths(host: string): string[] {
    return this.asked.filter((u) => new URL(u).hostname === host).map((u) => new URL(u).pathname);
  }
}

const noMaps: { readonly ok: false } & Refusal = { ok: false, outcome: 'network', retryAfterMs: null, detail: 'no Maps in this test' };
const refused = (outcome: Refusal['outcome']): Answer => ({ ok: false, outcome, retryAfterMs: null, detail: 'test' });
const page = (url: string, body: string): Answer => ({ ok: true, value: { url, finalUrl: url, status: 200, body } });
const mailto = (address: string): string => `<html><body><a href="mailto:${address}">write to us</a></body></html>`;
const at = (url: string): { host: string; path: string } => ({ host: new URL(url).hostname, path: new URL(url).pathname });
const mapsPlace = (n: number, website: string): PlacePatch => ({ key: `cid:${n}` as PlacePatch['key'], source: 'maps', title: `Place ${n}`, website });

describe('a site that answers only on www.', () => {
  it('is visited on www. when the list says www., and its mail domain stays bare', async () => {
    const w = await new World((url) => {
      const { host, path } = at(url);
      if (host !== 'www.only-www.test') return refused('network');
      return path === '/' ? page(url, mailto('info@only-www.test')) : refused('not_found');
    }).open();
    expect(await w.import(['https://www.only-www.test/contatti'])).toMatchObject({ added: 1 });
    await w.email('pending');

    const s = await w.snapshot();
    expect(s.totals).toMatchObject({ withEmail: 1, emailFailed: 0 });
    expect(w.paths('only-www.test')).toEqual([]);
    const [place] = (await w.cmd({ type: 'library', filter: { area: null, query: '', source: 'all', email: 'all', phone: false, website: false, reviews: false }, page: 0 })).rows;
    expect(place?.place).toMatchObject({ websiteDomain: 'only-www.test', emails: ['info@only-www.test'] });
  });

  it('stays one place when it was saved without www. and is imported again with it', async () => {
    const w = await new World(() => refused('network')).open();
    expect(await w.import(['same-place.test'])).toMatchObject({ added: 1 });
    expect(await w.import(['www.same-place.test', 'https://www.same-place.test/'])).toMatchObject({ added: 0, duplicates: 2 });
    expect((await w.snapshot()).totals.places).toBe(1);
  });
});

describe('a site saved without www. before, that answers only there', () => {
  it('is visited on www. once the list says so, and stays one place', async () => {
    const w = await new World((url) => {
      const { host, path } = at(url);
      if (host !== 'www.moved.test') return refused('network');
      return path === '/' ? page(url, mailto('info@moved.test')) : refused('not_found');
    }).open();
    await w.import(['moved.test']);
    await w.email('pending', 2 * 3600_000);
    expect((await w.snapshot()).totals).toMatchObject({ withEmail: 0, emailRetryable: 1 });

    expect(await w.import(['www.moved.test'])).toMatchObject({ added: 0, duplicates: 1 });
    await w.email('retry-failed');
    expect((await w.snapshot()).totals).toMatchObject({ places: 1, withEmail: 1 });

    await w.import(['moved.test']);
    const [row] = (await w.cmd({ type: 'library', filter: { area: null, query: '', source: 'all', email: 'all', phone: false, website: false, reviews: false }, page: 0 })).rows;
    expect(row?.place.website).toBe('https://www.moved.test');
  });
});

describe('a saved page that is gone', () => {
  it('falls back to the root of the domain once', async () => {
    const w = await new World((url) => (at(url).path === '/' ? page(url, mailto('info@shop.test')) : refused('not_found'))).open();
    await w.save([mapsPlace(1, 'https://shop.test/old-page')]);
    await w.email('pending');

    expect(await w.emailsOf('cid:1')).toEqual(['info@shop.test']);
    const paths = w.paths('shop.test');
    expect(paths.filter((p) => p === '/old-page')).toHaveLength(1);
    expect(paths.filter((p) => p === '/')).toHaveLength(1);
  });

  it('asks the root only once when the root is gone too, and ends not found', async () => {
    const w = await new World(() => refused('not_found')).open();
    await w.save([mapsPlace(1, 'https://gone.test/old-page'), mapsPlace(2, 'https://root-gone.test/')]);
    await w.email('pending');

    const s = await w.snapshot();
    expect(s.totals).toMatchObject({ emailFailed: 2, emailRetryable: 0, emailPending: 0 });
    expect(w.paths('gone.test').filter((p) => p === '/')).toHaveLength(1);
    expect(w.paths('root-gone.test').filter((p) => p === '/')).toHaveLength(1);
  });
});

describe('a slow site', () => {
  it('keeps the address it read before its time ran out', async () => {
    const links = '<a href="/contatti">Contatti</a><a href="/chi-siamo">Chi siamo</a><a href="/privacy">Privacy</a><a href="/note-legali">Note legali</a>';
    const w = await new World((url) => {
      const { path } = at(url);
      if (path === '/robots.txt' || path.endsWith('.xml')) {
        return path === '/sitemap.xml'
          ? page(url, '<sitemapindex><sitemap><loc>https://slow.test/page-sitemap.xml</loc></sitemap><sitemap><loc>https://slow.test/post-sitemap.xml</loc></sitemap></sitemapindex>')
          : path.includes('-sitemap') ? page(url, '<urlset><url><loc>https://slow.test/contatti</loc></url></urlset>') : refused('not_found');
      }
      return page(url, `<html><body><p>${path}</p><a href="mailto:info@slow-group.test">mail</a>${links}</body></html>`);
    }, 7_000).open();
    await w.import(['slow.test']);
    await w.email('pending', 10 * 60_000);

    const s = await w.snapshot();
    expect(s.totals).toMatchObject({ withEmail: 1, emailPending: 0 });
    expect(await w.emailsOf((await w.cmd({ type: 'library', filter: { area: null, query: '', source: 'all', email: 'all', phone: false, website: false, reviews: false }, page: 0 })).rows[0]!.place.key)).toEqual(['info@slow-group.test']);
  });
});

describe('asking again the sites that gave nothing', () => {
  const build = async () => {
    let changed = false;
    const w = await new World((url) => {
      const { host, path } = at(url);
      if (changed && host !== 'offline.test') return path === '/' ? page(url, mailto(`info@${host}`)) : refused('not_found');
      switch (host) {
        case 'quiet.test':
          return path === '/' ? page(url, '<html><body>No address here</body></html>') : refused('not_found');
        case 'refuses.test':
          return path === '/' ? refused('forbidden') : refused('not_found');
        case 'missing.test':
          return refused('not_found');
        case 'offline.test':
          return refused('network');
        default:
          return path === '/' ? page(url, mailto(`info@${host}`)) : refused('not_found');
      }
    }).open();
    await w.import(['quiet.test', 'refuses.test', 'missing.test', 'offline.test', 'found.test']);
    await w.email('pending', 2 * 3600_000);
    return { w, change: () => (changed = true) };
  };

  it('counts them apart from the sites that can be retried', async () => {
    const { w } = await build();
    expect((await w.snapshot()).totals).toMatchObject({ withEmail: 1, emailPending: 0, emailRetryable: 1, emailRecheckable: 3 });
  });

  it('asks them only on the recheck scope, never on the default run or a retry run', async () => {
    const { w, change } = await build();
    change();
    const before = w.asked.length;
    await expect(w.cmd({ type: 'start-run', config: { kind: 'email', scope: 'pending' } })).resolves.toBeDefined();
    await w.run(60_000);
    expect(w.asked.length).toBe(before);
    await w.email('retry-failed', 2 * 3600_000);
    expect(w.asked.slice(before).every((u) => at(u).host === 'offline.test')).toBe(true);

    const asked = w.asked.length;
    await w.email('recheck');
    const hosts = new Set(w.asked.slice(asked).map((u) => at(u).host));
    expect([...hosts].sort()).toEqual(['missing.test', 'quiet.test', 'refuses.test']);
    expect((await w.snapshot()).totals).toMatchObject({ withEmail: 4, emailRecheckable: 0 });
  });
});
