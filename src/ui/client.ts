// The panel's only door to the worker. The demo swaps this for a fake that answers from fixtures.
import { PORT_NAME, TRANSFER_PORT_NAME, type Command, type CommandError, type CommandResult, type Envelope, type Epoch, type ExportFormat, type LibraryFilter, type Reply, type ReplyOf } from '../contract';
import { receiveExport, sendBackup, type SavedExport } from './transfer';

export type Connection = 'connecting' | 'live' | 'reconnecting';

export type ClientEvent =
  | { readonly type: 'changed'; readonly seq: number; readonly epoch: Epoch }
  | { readonly type: 'connection'; readonly state: Connection };

export interface PanelClient {
  send<C extends Command>(command: C): Promise<ReplyOf<C>>;
  /** An export of any size, as a file ready to save. */
  exportFile(format: ExportFormat, filter?: LibraryFilter): Promise<Reply<SavedExport>>;
  /** Restores a backup file of any size. */
  restoreFile(fileName: string, file: Blob): Promise<Reply<CommandResult['restore-backup']>>;
  /** Change notices and connection changes. Returns the unsubscribe function. */
  subscribe(listener: (event: ClientEvent) => void): () => void;
}

const failure = (code: CommandError['code'], message: string) => ({ ok: false, error: { code, message } }) as const;

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;

/** Checks the envelope of a reply. The value is trusted: it comes from this extension's own worker. */
function parseReply<C extends Command>(raw: unknown): ReplyOf<C> {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') return failure('internal', 'The worker sent an answer the panel cannot read.');
  if (raw.ok) return 'value' in raw ? (raw as ReplyOf<C>) : failure('internal', 'The worker answered without a value.');
  const e = raw.error;
  return isRecord(e) && typeof e.message === 'string' ? (raw as ReplyOf<C>) : failure('internal', 'The worker reported an unknown error.');
}

function parseChanged(raw: unknown): ClientEvent | null {
  if (!isRecord(raw) || raw.type !== 'changed' || typeof raw.seq !== 'number' || typeof raw.epoch !== 'number') return null;
  return { type: 'changed', seq: raw.seq, epoch: raw.epoch as Epoch };
}

const RETRY_MS = [500, 1_000, 2_000, 5_000] as const;

/** The real transport: `chrome.runtime.sendMessage` for commands, a long-lived port for change notices. */
export function chromeClient(): PanelClient {
  const listeners = new Set<(e: ClientEvent) => void>();
  const emit = (e: ClientEvent): void => listeners.forEach((l) => l(e));
  let attempt = 0;
  let started = false;

  const connect = (): void => {
    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: PORT_NAME });
    } catch {
      retry();
      return;
    }
    port.onMessage.addListener((msg: unknown) => {
      attempt = 0;
      const e = parseChanged(msg);
      if (e !== null) emit(e);
    });
    port.onDisconnect.addListener(() => {
      emit({ type: 'connection', state: 'reconnecting' });
      retry();
    });
    emit({ type: 'connection', state: 'live' });
  };
  const retry = (): void => {
    const wait = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
    attempt++;
    setTimeout(connect, wait);
  };

  return {
    async send<C extends Command>(command: C): Promise<ReplyOf<C>> {
      const envelope: Envelope = { gm2: 1, command };
      try {
        return parseReply<C>(await chrome.runtime.sendMessage(envelope));
      } catch (err) {
        emit({ type: 'connection', state: 'reconnecting' });
        return failure('internal', err instanceof Error ? err.message : 'The worker did not answer.');
      }
    },
    exportFile: (format, filter) => receiveExport(() => chrome.runtime.connect({ name: TRANSFER_PORT_NAME }), format, filter),
    restoreFile: (fileName, file) => sendBackup(() => chrome.runtime.connect({ name: TRANSFER_PORT_NAME }), fileName, file),
    subscribe(listener) {
      listeners.add(listener);
      if (!started) {
        started = true;
        emit({ type: 'connection', state: 'connecting' });
        connect();
      }
      return () => listeners.delete(listener);
    },
  };
}
