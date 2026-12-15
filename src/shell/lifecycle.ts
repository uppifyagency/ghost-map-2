// Keeps the worker alive while a run is running, and wakes it if Chrome stopped it.
//
// Two mechanisms, both documented by Chrome:
// - A `chrome.alarms` alarm (30 s period, the minimum since Chrome 120) wakes a stopped
//   worker. Its handler opens the core, which starts a new life and leases again.
// - Between alarms, a call to an extension API every 20 s resets the idle timer
//   (Chrome 110+), the technique shown in "The extension service worker lifecycle".
// When nothing runs, neither exists, so Chrome may stop the worker.

export const TICK_ALARM = 'gm2-tick';
export const ALARM_PERIOD_MIN = 0.5;
export const HEARTBEAT_MS = 20_000;

export type Liveness = { readonly running: number; readonly paused: number };

export type LifecycleDeps = {
  readonly liveness: () => Promise<Liveness>;
  readonly alarms: Pick<typeof chrome.alarms, 'create' | 'clear' | 'get'>;
  readonly heartbeat: () => Promise<unknown>;
  /** Called when no run is running or paused: nothing needs the Maps work tab any more. */
  readonly idle: () => Promise<void>;
};

export function createLifecycle(deps: LifecycleDeps): { sync(): Promise<void> } {
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let chain: Promise<void> = Promise.resolve();
  let waiting: Promise<void> | null = null;

  const apply = async (): Promise<void> => {
    const live = await deps.liveness();
    if (live.running > 0) {
      heartbeat ??= setInterval(() => void deps.heartbeat().catch(() => undefined), HEARTBEAT_MS);
      if ((await deps.alarms.get(TICK_ALARM)) === undefined) {
        await deps.alarms.create(TICK_ALARM, { periodInMinutes: ALARM_PERIOD_MIN, delayInMinutes: ALARM_PERIOD_MIN });
      }
      return;
    }
    if (heartbeat !== null) clearInterval(heartbeat);
    heartbeat = null;
    await deps.alarms.clear(TICK_ALARM);
    if (live.paused === 0) await deps.idle();
  };

  return {
    // Each pass reads the ledger inside the chain, so the last pass applies the latest state.
    // Calls that arrive while a pass is waiting to start share it.
    sync() {
      if (waiting !== null) return waiting;
      const next = chain.then(() => {
        waiting = null;
        return apply();
      });
      waiting = next;
      chain = next.catch(() => undefined);
      return next;
    },
  };
}
