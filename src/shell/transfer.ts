// The worker's side of a file transfer: an export goes out in pieces, a backup comes in
// in pieces, and every command still passes the same envelope check as a message.
import {
  TRANSFER_PIECE_CHARS,
  type Command,
  type CommandError,
  type CommandResult,
  type Reply,
  type TransferDown,
} from '../contract';
import type { Commands } from '../core/commands';
import { isRecord } from '../export/parse';
import { parseEnvelope, senderRefusal, type Sender } from './envelope';

/** What the worker needs of a `chrome.runtime.Port`. */
export interface TransferPort {
  readonly sender?: Sender | undefined;
  postMessage(message: TransferDown): void;
  readonly onMessage: { addListener(fn: (message: unknown) => void): void };
  readonly onDisconnect: { addListener(fn: () => void): void };
  disconnect(): void;
}

export type Handle = <T extends Command['type']>(command: Extract<Command, { type: T }>) => Promise<Reply<CommandResult[T]>>;

const failure = (code: CommandError['code'], message: string) => ({ ok: false, error: { code, message } }) as const;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Takes a transfer port from an extension page and serves it. Listens at once, so the first
 * message is not lost while the core opens.
 */
export function acceptTransfer(port: TransferPort, extensionId: string, commands: () => Promise<Pick<Commands, 'handle'>>): void {
  if (senderRefusal(port.sender ?? {}, { type: 'snapshot' }, extensionId) !== null) {
    port.disconnect();
    return;
  }
  serveTransfer(port, async (command) => (await commands()).handle(command));
}

/** Serves one transfer on `port`. The panel closes the port once it has the final reply. */
export function serveTransfer(port: TransferPort, handle: Handle): void {
  let state: { tag: 'waiting' } | { tag: 'receiving'; fileName: string; pieces: string[] } | { tag: 'busy' } = { tag: 'waiting' };
  let open = true;
  const post = (m: TransferDown): void => {
    if (!open) return;
    try {
      port.postMessage(m);
    } catch {
      // The panel left: the port is closed, and nobody is waiting for the rest.
      open = false;
    }
  };
  const refuse = (text: string): void => {
    post({ type: state.tag === 'receiving' ? 'restored' : 'exported', reply: failure('invalid', text) });
    port.disconnect();
    open = false;
  };
  port.onDisconnect.addListener(() => {
    open = false;
    state = { tag: 'busy' };
  });
  port.onMessage.addListener((raw) => {
    if (!isRecord(raw)) return refuse('not a transfer message');
    switch (state.tag) {
      case 'waiting':
        if (raw['type'] === 'restore' && typeof raw['fileName'] === 'string') {
          state = { tag: 'receiving', fileName: raw['fileName'], pieces: [] };
          return;
        }
        if (raw['type'] === 'export') {
          state = { tag: 'busy' };
          void sendExport({ ...raw, type: 'export' }, handle, post);
          return;
        }
        return refuse('a transfer starts with export or restore');
      case 'receiving':
        if (raw['type'] === 'piece' && typeof raw['text'] === 'string') {
          state.pieces.push(raw['text']);
          post({ type: 'ack' });
          return;
        }
        if (raw['type'] === 'end') {
          const text = state.pieces.join('');
          const fileName = state.fileName;
          state = { tag: 'busy' };
          void restore(fileName, text, handle, post);
          return;
        }
        return refuse('a restore takes pieces, then end');
      case 'busy':
        return;
    }
  });
}

async function sendExport(command: Record<string, unknown>, handle: Handle, post: (m: TransferDown) => void): Promise<void> {
  const parsed = parseEnvelope({ gm2: 1, command });
  if (!parsed.ok || parsed.envelope.command.type !== 'export') {
    post({ type: 'exported', reply: failure('invalid', parsed.ok ? 'not an export' : parsed.message) });
    return;
  }
  let reply: Reply<CommandResult['export']>;
  try {
    reply = await handle<'export'>(parsed.envelope.command);
  } catch (e) {
    post({ type: 'exported', reply: failure('internal', message(e)) });
    return;
  }
  if (!reply.ok) {
    post({ type: 'exported', reply });
    return;
  }
  const { text, ...meta } = reply.value;
  for (let i = 0; i < text.length; i += TRANSFER_PIECE_CHARS) post({ type: 'piece', text: text.slice(i, i + TRANSFER_PIECE_CHARS) });
  post({ type: 'exported', reply: { ok: true, value: meta } });
}

async function restore(fileName: string, text: string, handle: Handle, post: (m: TransferDown) => void): Promise<void> {
  const parsed = parseEnvelope({ gm2: 1, command: { type: 'restore-backup', fileName, text } });
  if (!parsed.ok || parsed.envelope.command.type !== 'restore-backup') {
    post({ type: 'restored', reply: failure('invalid', parsed.ok ? 'not a restore' : parsed.message) });
    return;
  }
  try {
    post({ type: 'restored', reply: await handle<'restore-backup'>(parsed.envelope.command) });
  } catch (e) {
    post({ type: 'restored', reply: failure('internal', message(e)) });
  }
}

/**
 * Chrome refuses a message over 64 MiB once escaped (measured), and its sendResponse can be called
 * only once: a refused answer leaves the caller waiting forever. Half the limit leaves room for
 * characters that take more than one byte.
 */
export const MESSAGE_LIMIT_CHARS = 32 * 1024 * 1024;

/** Answers a message, or says why the answer is too large to send, so the caller never waits forever. */
export function answer(sendResponse: (reply: Reply<unknown>) => void, limit = MESSAGE_LIMIT_CHARS): (reply: Reply<unknown>) => void {
  return (reply) => {
    const size = JSON.stringify(reply).length;
    sendResponse(size <= limit ? reply : failure('busy', `The answer is too large for one message (${size} characters). Save large files from the panel.`));
  };
}
