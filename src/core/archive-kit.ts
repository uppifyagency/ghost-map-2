// An archive for tests: the real core, email handler, exporter and backup reader.
// Only the network and the clock are fake.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import type { Command, CommandResult, GateResult, SitePage } from '../contract';
import { siteEmailHandler } from '../email/handler';
import { backupReader, exporter } from '../export';
import { restoreBatchHandler } from './engine';
import { openCore, type Core } from './index';
import { FakeTime, flush, testHandlers } from './test-kit';

export type Site = (url: URL) => GateResult<SitePage>;
export const page = (url: URL, body: string, status = 200): GateResult<SitePage> => ({ ok: true, value: { url: url.href, finalUrl: url.href, status, body } });
export const refused = <T,>(outcome: 'network' | 'not_found'): GateResult<T> => ({ ok: false, outcome, retryAfterMs: null, detail: 'test' });
/** Every home page shows info@<host>; every other path is missing. */
const homes: Site = (u) => (u.pathname === '/' ? page(u, `<html><body><a href="mailto:info@${u.hostname}">mail</a></body></html>`) : refused('not_found'));

let n = 0;
export class Archive {
  readonly time = new FakeTime();
  private readonly factory = new IDBFactory();
  private readonly name = `restore-trust-${++n}`;
  core!: Core;
  constructor(private readonly site: Site = homes) {}

  async open(): Promise<this> {
    const scope = this.time.scope();
    this.core = await openCore({
      indexedDB: this.factory, keyRange: IDBKeyRange, dbName: this.name,
      handlers: testHandlers({ 'site-email': siteEmailHandler, 'restore-batch': restoreBatchHandler }),
      maps: { search: async () => refused('network'), place: async () => refused('network'), reviews: async () => refused('network') },
      site: { fetch: async ({ url }) => this.site(new URL(url)) },
      clock: this.time, scheduler: scope, exporter, backup: backupReader,
      geocode: async () => null, openMapsTab: async () => true, readMapView: async () => ({ tag: 'no-maps-tab' }),
    });
    return this;
  }

  async cmd<T extends Command['type']>(command: Extract<Command, { type: T }>): Promise<CommandResult[T]> {
    const r = await this.core.commands.handle<T>(command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    return r.value;
  }

  async go(ms: number, step = 1000): Promise<void> {
    for (let t = 0; t < ms; t += step) {
      await this.time.advance(step);
      await flush();
    }
    await this.core.engine.settled();
    await flush();
  }

  import(hosts: string[]) {
    return this.cmd({ type: 'import-websites', fileName: 'sites.txt', hosts });
  }

  async findEmails(ms = 300_000): Promise<void> {
    await this.cmd({ type: 'start-run', config: { kind: 'email', scope: 'pending' } });
    await this.go(ms);
  }

  async backup(): Promise<string> {
    return (await this.cmd({ type: 'export', format: 'backup-jsonl' })).text;
  }

  async restore(text: string, fileName = 'backup.jsonl') {
    const reply = await this.cmd({ type: 'restore-backup', fileName, text });
    await this.go(5000);
    return reply;
  }

  /** Email status and check time of each site, as the Places JSON export shows them. */
  async emailColumns(): Promise<Record<string, { emails: readonly string[]; status: string; checkedAt: number | null }>> {
    const file = await this.cmd({ type: 'export', format: 'places-json' });
    const doc: { places: { websiteDomain: string; emails: string[]; emailStatus: string; emailCheckedAt: number | null }[] } = JSON.parse(file.text);
    return Object.fromEntries(doc.places.map((p) => [p.websiteDomain, { emails: p.emails, status: p.emailStatus, checkedAt: p.emailCheckedAt }]));
  }

  async totals() {
    return (await this.cmd({ type: 'snapshot' })).totals;
  }
}

