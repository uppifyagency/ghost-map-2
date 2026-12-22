// The panel's side of a file transfer. An export arrives in pieces that become one Blob without
// a second copy of the text; a backup leaves in pieces read from the file one at a time.
import {
  TRANSFER_PIECE_CHARS,
  type CommandError,
  type CommandResult,
  type ExportMeta,
  type ExportFormat,
  type LibraryFilter,
  type Reply,
  type TransferUp,
} from '../contract';

/** What the panel needs of a `chrome.runtime.Port`. */
export interface PanelPort {
  postMessage(message: TransferUp): void;
  readonly onMessage: { addListener(fn: (message: unknown) => void): void };
  readonly onDisconnect: { addListener(fn: () => void): void };
  disconnect(): void;
}

/** An export ready to save. */
export type SavedExport = ExportMeta & { readonly blob: Blob };

const failure = (code: CommandError['code'], message: string) => ({ ok: false, error: { code, message } }) as const;
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

const CUT = 'The connection to Ghost Map closed before the transfer finished. Try again.';

/** Checks the envelope of a final reply. The value is trusted: it comes from this extension's own worker. */
function parseReply<T>(raw: unknown): Reply<T> {
  if (!isRecord(raw) || typeof raw['ok'] !== 'boolean') return failure('internal', 'The worker sent an answer the panel cannot read.');
  if (raw['ok']) return 'value' in raw ? (raw as Reply<T>) : failure('internal', 'The worker answered without a value.');
  const e = raw['error'];
  return isRecord(e) && typeof e['message'] === 'string' ? (raw as Reply<T>) : failure('internal', 'The worker reported an unknown error.');
}

/**
 * Opens a port and settles on the message `done` picks out, or on the port closing first.
 * `piece` sees every piece of text before that.
 */
function exchange<T>(
  connect: () => PanelPort,
  done: 'exported' | 'restored',
  piece: (text: string) => void,
  start: (port: PanelPort, acked: () => Promise<void>) => Promise<void>,
): Promise<Reply<T>> {
  return new Promise((resolve) => {
    let port: PanelPort;
    try {
      port = connect();
    } catch (e) {
      resolve(failure('internal', e instanceof Error ? e.message : CUT));
      return;
    }
    let settled = false;
    let ack: (() => void) | null = null;
    const acked = (): Promise<void> => new Promise((r) => {
      ack = r;
    });
    const settle = (reply: Reply<T>): void => {
      if (settled) return;
      settled = true;
      resolve(reply);
      port.disconnect();
    };
    port.onDisconnect.addListener(() => settle(failure('internal', CUT)));
    port.onMessage.addListener((m) => {
      if (!isRecord(m)) return;
      if (m['type'] === 'piece' && typeof m['text'] === 'string') piece(m['text']);
      else if (m['type'] === 'ack') ack?.();
      else if (m['type'] === done) settle(parseReply<T>(m['reply']));
    });
    start(port, acked).catch((e: unknown) => settle(failure('internal', e instanceof Error ? e.message : String(e))));
  });
}

export async function receiveExport(connect: () => PanelPort, format: ExportFormat, filter?: LibraryFilter): Promise<Reply<SavedExport>> {
  const parts: Blob[] = [];
  const reply = await exchange<ExportMeta>(
    connect,
    'exported',
    (text) => parts.push(new Blob([text])),
    async (port) => port.postMessage(filter === undefined ? { type: 'export', format } : { type: 'export', format, filter }),
  );
  return reply.ok ? { ok: true, value: { ...reply.value, blob: new Blob(parts, { type: reply.value.mime }) } } : reply;
}

/** Bytes read from the file at a time. UTF-8 never decodes to more characters than bytes. */
const READ_BYTES = TRANSFER_PIECE_CHARS;

export function sendBackup(connect: () => PanelPort, fileName: string, file: Blob): Promise<Reply<CommandResult['restore-backup']>> {
  return exchange<CommandResult['restore-backup']>(connect, 'restored', () => undefined, async (port, acked) => {
    const piece = async (text: string): Promise<void> => {
      if (text === '') return;
      const arrived = acked();
      port.postMessage({ type: 'piece', text });
      await arrived;
    };
    port.postMessage({ type: 'restore', fileName });
    const decoder = new TextDecoder();
    for (let at = 0; at < file.size; at += READ_BYTES) {
      await piece(decoder.decode(await file.slice(at, at + READ_BYTES).arrayBuffer(), { stream: true }));
    }
    await piece(decoder.decode());
    port.postMessage({ type: 'end' });
  });
}
