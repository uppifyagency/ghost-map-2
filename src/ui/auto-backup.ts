// The automatic backup runs in the panel, because only a page can save a file without a new
// permission. While a panel is open it asks the worker every minute whether a backup is due; the
// worker gives the claim to one panel at a time, and counts the backup only when the panel says
// the file was handed to Chrome.
import { useEffect } from 'preact/hooks';
import type { AutoBackupEvery } from '../contract';
import type { PanelClient } from './client';
import { saveFile } from './widgets';

export const AUTO_BACKUP_CHECK_MS = 60_000;

/** Asks once now and then every minute while the backup is on. `saved` hears of each file handed over. */
export function useAutoBackup(client: PanelClient, every: AutoBackupEvery, saved: (fileName: string) => void, refresh: () => void): void {
  useEffect(() => {
    if (every === 'off') return;
    let busy = false;
    const attempt = async (): Promise<void> => {
      if (busy) return;
      busy = true;
      try {
        const claim = await client.send({ type: 'auto-backup-claim' });
        if (!claim.ok || claim.value.token === null) return;
        const file = await client.exportFile('backup-jsonl');
        let handed = false;
        if (file.ok) {
          try {
            saveFile(file.value);
            handed = true;
          } catch {
            handed = false;
          }
        }
        await client.send({ type: 'auto-backup-done', token: claim.value.token, saved: handed });
        if (handed && file.ok) saved(file.value.fileName);
        refresh();
      } finally {
        busy = false;
      }
    };
    void attempt();
    const timer = setInterval(() => void attempt(), AUTO_BACKUP_CHECK_MS);
    return () => clearInterval(timer);
  }, [client, every]);
}
