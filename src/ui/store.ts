// Keeps the newest snapshot on screen. Asks for one at start and after each change notice.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { CommandError, Snapshot } from '../contract';
import type { ClientEvent, Connection, PanelClient } from './client';

/** True when `next` should replace `shown`: a later archive generation, or a later commit in the same one. */
export function isNewer(shown: Snapshot | null, next: Snapshot): boolean {
  if (shown === null) return true;
  if (next.epoch !== shown.epoch) return next.epoch > shown.epoch;
  return next.seq > shown.seq;
}

/** True when a change notice describes something the snapshot on screen does not have yet. */
export function noticeIsNews(shown: Snapshot | null, e: Extract<ClientEvent, { type: 'changed' }>): boolean {
  return shown === null || e.epoch !== shown.epoch || e.seq > shown.seq;
}

export type PanelData = {
  readonly snapshot: Snapshot | null;
  /** When the snapshot on screen arrived, by the panel's clock. */
  readonly receivedAt: number | null;
  readonly connection: Connection;
  /** The last snapshot request failed. Kept with the old snapshot, which stays on screen. */
  readonly error: CommandError | null;
  readonly refresh: () => void;
};

export function usePanelData(client: PanelClient, clock: () => number): PanelData {
  const [state, setState] = useState<Omit<PanelData, 'refresh'>>({ snapshot: null, receivedAt: null, connection: 'connecting', error: null });
  const shown = useRef<Snapshot | null>(null);
  const fetching = useRef(false);
  const again = useRef(false);
  const refresh = useRef<() => void>(() => undefined);

  refresh.current = () => {
    if (fetching.current) {
      again.current = true;
      return;
    }
    fetching.current = true;
    void client.send({ type: 'snapshot' }).then((reply) => {
      fetching.current = false;
      if (reply.ok) {
        const next = reply.value;
        if (isNewer(shown.current, next)) {
          shown.current = next;
          setState((s) => ({ ...s, snapshot: next, receivedAt: clock(), connection: 'live', error: null }));
        } else setState((s) => (s.error === null && s.connection === 'live' ? s : { ...s, connection: 'live', error: null }));
      } else setState((s) => ({ ...s, error: reply.error }));
      if (again.current) {
        again.current = false;
        refresh.current();
      }
    });
  };

  useEffect(() => {
    const off = client.subscribe((e) => {
      if (e.type === 'connection') {
        setState((s) => (s.connection === e.state ? s : { ...s, connection: e.state }));
        if (e.state === 'live') refresh.current();
      } else if (noticeIsNews(shown.current, e)) refresh.current();
    });
    refresh.current();
    return off;
  }, [client]);

  return { ...state, refresh: () => refresh.current() };
}
