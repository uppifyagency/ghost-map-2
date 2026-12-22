// Files of any size between the panel and the worker: the real panel side, the real worker side and
// the real core, joined by ports that behave like Chrome's (copies, delivered later, refused over 64 MiB).
import { expect, it } from 'vitest';
import { TRANSFER_PIECE_CHARS, type LibraryFilter, type Reply } from '../contract';
import { Archive } from '../core/archive-kit';
import { receiveExport, sendBackup, type PanelPort } from '../ui/transfer';
import { answer, serveTransfer, acceptTransfer, type TransferPort } from './transfer';

/** Chrome refuses a message whose JSON is longer than this. */
const CHROME_LIMIT = 64 * 1024 * 1024;

type Listener<A extends unknown[]> = (...a: A) => void;
class Side {
  readonly messages: Listener<[unknown]>[] = [];
  readonly closes: Listener<[]>[] = [];
  readonly onMessage = { addListener: (fn: Listener<[unknown]>) => void this.messages.push(fn) };
  readonly onDisconnect = { addListener: (fn: Listener<[]>) => void this.closes.push(fn) };
}

/** Two ends of one port. `sent` keeps the JSON length of every message, both ways. */
function ports(sender: TransferPort['sender'] = { id: 'ext', url: 'chrome-extension://ext/panel.html' }) {
  const a = new Side();
  const b = new Side();
  const sent: number[] = [];
  let open = true;
  const end = (self: Side, other: Side) => ({
    onMessage: self.onMessage,
    onDisconnect: self.onDisconnect,
    postMessage(m: unknown) {
      if (!open) throw new Error('Attempting to use a disconnected port object');
      const json = JSON.stringify(m);
      sent.push(json.length);
      if (json.length > CHROME_LIMIT) throw new Error('Message length exceeded maximum allowed length.');
      setTimeout(() => {
        if (open) other.messages.forEach((l) => l(JSON.parse(json)));
      }, 0);
    },
    disconnect() {
      if (!open) return;
      open = false;
      setTimeout(() => other.closes.forEach((l) => l()), 0);
    },
  });
  const panel: PanelPort = end(a, b);
  const worker: TransferPort = { ...end(b, a), sender };
  return { panel, worker, sent };
}

const linked = (archive: Archive) => {
  const p = ports();
  serveTransfer(p.worker, (command) => archive.core.commands.handle(command));
  return p;
};

const HEADER = (places: number, reviews: number) =>
  `{"format":"ghost-map-2-backup","formatVersion":1,"createdAt":"2026-01-01T00:00:00.000Z","places":${places},"reviews":${reviews}}`;

/** A backup of one place with `count` reviews of `chars` characters each. */
function bigBackup(count: number, chars: number, letter = 'a'): string {
  const lines = [HEADER(1, count), JSON.stringify({ type: 'place', place: { key: 'cid:1', source: 'maps', title: 'Trattoria Example' } })];
  for (let i = 0; i < count; i++) {
    lines.push(JSON.stringify({ type: 'review', review: { placeKey: 'cid:1', reviewId: `r${i}`, rating: 5, text: letter.repeat(chars), language: 'it', publishedAt: 1, editedAt: null, ownerReply: null, author: null, fetchedAt: 1 } }));
  }
  return `${lines.join('\n')}\n`;
}

const value = <T,>(r: Reply<T>): T => {
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
};

it('an export larger than one piece arrives whole, and no message comes near the limit', async () => {
  const a = await new Archive().open();
  await a.restore(bigBackup(10, 100_000));
  const direct = await a.cmd({ type: 'export', format: 'backup-jsonl' });
  expect(direct.text.length).toBeGreaterThan(2 * TRANSFER_PIECE_CHARS);

  const p = linked(a);
  const saved = value(await receiveExport(() => p.panel, 'backup-jsonl'));

  expect(await saved.blob.text()).toBe(direct.text);
  expect(saved).toMatchObject({ fileName: direct.fileName, mime: direct.mime, rows: 11 });
  expect(saved.blob.type).toBe(direct.mime);
  expect(p.sent.length).toBeGreaterThan(3);
  expect(Math.max(...p.sent)).toBeLessThan(TRANSFER_PIECE_CHARS + 1000);
});

it('a filtered export goes through the same transfer', async () => {
  const a = await new Archive().open();
  await a.import(['one.test', 'two.test']);
  const p = linked(a);
  const filter: LibraryFilter = { area: null, query: 'two', source: 'all', email: 'all', phone: false, website: false, reviews: false };
  const saved = value(await receiveExport(() => p.panel, 'places-csv', filter));
  expect(saved.rows).toBe(1);
  expect(await saved.blob.text()).toContain('two.test');
});

it('a backup restored in pieces gives back every row and every character', async () => {
  const a = await new Archive().open();
  // Three-byte characters, so a piece boundary falls inside one of them.
  await a.restore(bigBackup(4, 100_000, '€'));
  const file = new Blob([(await a.cmd({ type: 'export', format: 'backup-jsonl' })).text]);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const cuts = Array.from({ length: Math.floor(bytes.length / TRANSFER_PIECE_CHARS) }, (_, i) => bytes[(i + 1) * TRANSFER_PIECE_CHARS]!);
  expect(cuts.some((b) => (b & 0xc0) === 0x80)).toBe(true);

  const b = await new Archive().open();
  const p = linked(b);
  const reply = value(await sendBackup(() => p.panel, 'big.jsonl', file));
  expect(reply).toMatchObject({ declaredRows: 5, missingRows: 0 });
  await b.go(10_000);

  const back = await b.cmd({ type: 'export', format: 'reviews-jsonl' });
  expect(back.rows).toBe(4);
  expect(back.text).toBe((await a.cmd({ type: 'export', format: 'reviews-jsonl' })).text);
  expect(Math.max(...p.sent)).toBeLessThan(TRANSFER_PIECE_CHARS + 1000);
});

it('a refused backup comes back as the reason, not as silence', async () => {
  const b = await new Archive().open();
  const p = linked(b);
  const reply = await sendBackup(() => p.panel, 'notes.txt', new Blob(['hello\n']));
  expect(reply).toEqual({ ok: false, error: { code: 'invalid', message: 'Not a Ghost Map 2 backup: the first line is not JSON.' } });
});

it('a worker that dies mid-export ends the wait with a reason', async () => {
  const a = await new Archive().open();
  await a.restore(bigBackup(4, 100_000));
  const p = ports();
  serveTransfer({ ...p.worker, postMessage: (m) => (m.type === 'piece' ? p.worker.disconnect() : p.worker.postMessage(m)) }, (c) => a.core.commands.handle(c));
  const reply = await receiveExport(() => p.panel, 'backup-jsonl');
  expect(reply).toEqual({ ok: false, error: { code: 'internal', message: 'The connection to Ghost Map closed before the transfer finished. Try again.' } });
});

it('a panel that leaves mid-restore starts nothing', async () => {
  const b = await new Archive().open();
  const p = linked(b);
  p.panel.postMessage({ type: 'restore', fileName: 'half.jsonl' });
  p.panel.postMessage({ type: 'piece', text: bigBackup(1, 10) });
  p.panel.disconnect();
  await b.go(5000);
  const snap = await b.cmd({ type: 'snapshot' });
  expect(snap.runs).toEqual([]);
  expect(snap.totals.places).toBe(0);
});

it('a Maps page may not open a transfer', async () => {
  const b = await new Archive().open();
  const p = ports({ id: 'ext', url: 'https://www.google.com/maps/@1,2,3z', tab: {} });
  acceptTransfer(p.worker, 'ext', async () => b.core.commands);
  const reply = await receiveExport(() => p.panel, 'backup-jsonl');
  expect(reply.ok).toBe(false);
});

it('an answer too large for one message is replaced by the reason', () => {
  const got: Reply<unknown>[] = [];
  answer((r) => got.push(r), 1000)({ ok: true, value: 'x'.repeat(2000) });
  answer((r) => got.push(r), 1000)({ ok: true, value: 'small' });
  expect(got).toEqual([
    { ok: false, error: { code: 'busy', message: 'The answer is too large for one message (2022 characters). Save large files from the panel.' } },
    { ok: true, value: 'small' },
  ]);
});
