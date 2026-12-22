// Wires the core: ledger, gate, engine and commands over injected ports. No chrome.* here.
import { DEFAULT_SETTINGS, type BackupReader, type Exporter, type HandlerTable, type MapViewReading, type MapsTransport, type SiteTransport } from '../contract';
import { Commands, type Geocoder } from './commands';
import { Engine, type Clock, type Scheduler } from './engine';
import { CoreGate, MAPS_HOST } from './gate';
import { Ledger, type Listener } from './ledger';
import type { StorageEstimate } from './snapshot';

export type CoreDeps = {
  readonly indexedDB: IDBFactory;
  /** The IDBKeyRange that goes with `indexedDB`. Defaults to the global one. */
  readonly keyRange?: typeof IDBKeyRange;
  readonly dbName: string;
  readonly handlers: HandlerTable;
  readonly maps: MapsTransport;
  readonly site: SiteTransport;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly exporter: Exporter;
  readonly backup: BackupReader;
  readonly geocode: Geocoder;
  readonly openMapsTab: () => Promise<boolean>;
  readonly readMapView: () => Promise<MapViewReading>;
  readonly storage?: StorageEstimate;
  readonly random?: () => number;
};

export type Core = {
  readonly ledger: Ledger;
  readonly engine: Engine;
  readonly gate: CoreGate;
  readonly commands: Commands;
  /** Told the new seq and epoch after every commit. Returns the unsubscribe function. */
  subscribe(listener: Listener): () => void;
};

export function sleeper(scheduler: Scheduler): (ms: number, signal: AbortSignal) => Promise<void> {
  return (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const cancel = scheduler.later(ms, () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      });
      const onAbort = (): void => {
        cancel();
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
}

/** Opens the ledger, starts a new life of the engine, and returns the wired core. */
export async function openCore(deps: CoreDeps): Promise<Core> {
  const ledger = await Ledger.open(deps.dbName, deps.indexedDB, deps.keyRange ?? IDBKeyRange);
  let engine: Engine | undefined;
  const gate = new CoreGate({
    maps: deps.maps,
    site: deps.site,
    now: () => deps.clock.now(),
    sleep: sleeper(deps.scheduler),
    settings: () => engine?.currentSettings() ?? DEFAULT_SETTINGS,
    remember: (host, cooldown) => ledger.saveCooldown(host, cooldown),
  });
  const kept = await ledger.cooldown(MAPS_HOST);
  if (kept !== null) gate.restore(MAPS_HOST, kept);
  const started = new Engine({ ledger, handlers: deps.handlers, gate, clock: deps.clock, scheduler: deps.scheduler, ...(deps.random ? { random: deps.random } : {}) });
  engine = started;
  const commands = new Commands({
    ledger,
    engine: started,
    clock: deps.clock,
    exporter: deps.exporter,
    backup: deps.backup,
    geocode: deps.geocode,
    openMapsTab: deps.openMapsTab,
    readMapView: deps.readMapView,
    ...(deps.storage ? { storage: deps.storage } : {}),
  });
  await started.start();
  return { ledger, engine: started, gate, commands, subscribe: (l) => ledger.subscribe(l) };
}

export { Commands, Engine, CoreGate, Ledger };
export { restoreBatchHandler, POLICY, STALL_WINDOW, decide } from './engine';
export { mergePlace } from './ledger';
export { planGrid, discCoverage, haversineKm, TILE_RADIUS_KM, COVERING_SPACING_KM } from './geo';
export { AREA_LIMITS, validateConfig } from './plan';
