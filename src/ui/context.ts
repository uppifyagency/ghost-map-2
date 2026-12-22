// What every view can reach: the snapshot on screen, the clock, and the ways to act.
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Command, CommandResult, ExportFormat, LibraryFilter, Reply, ReplyOf, Snapshot, UiLanguage } from '../contract';
import type { SavedExport } from './transfer';
import type { Sheet } from './state';
import type { Action } from './truth';

export type Notice = { readonly text: (language: UiLanguage) => string; readonly tone: 'ok' | 'error' };

export type Panel = {
  readonly snapshot: Snapshot;
  readonly now: number;
  /** Sends a command, refreshes the snapshot, and reports a refusal as a notice. */
  readonly send: <C extends Command>(command: C, key?: string) => Promise<ReplyOf<C>>;
  /** Like `send`, for an export of any size: the file comes back ready to save. */
  readonly exportFile: (format: ExportFormat, filter: LibraryFilter | undefined, key: string) => Promise<Reply<SavedExport>>;
  /** Like `send`, for a backup file of any size. */
  readonly restoreFile: (fileName: string, file: Blob, key: string) => Promise<Reply<CommandResult['restore-backup']>>;
  readonly act: (action: Action, key?: string) => void;
  /** The key of the command in flight, so its button can show it is working. */
  readonly pending: string | null;
  readonly open: (sheet: Sheet) => void;
  readonly close: () => void;
  readonly notify: (n: Notice) => void;
  /** Refraction on the glass rim is on. */
  readonly lens: boolean;
};

export const PanelContext = createContext<Panel | null>(null);

export function usePanel(): Panel {
  const p = useContext(PanelContext);
  if (p === null) throw new Error('usePanel outside PanelContext');
  return p;
}
