// Commands for saved searches, the queue of area searches, and the columns of the places CSV.
import { SAVED_NAME_MAX, type AreaConfig, type Command, type CommandError, type CommandResult, type RunConfig, type SearchPlans } from '../contract';
import { COLUMN_HEADERS } from '../export/places-csv';
import type { Clock, Engine } from './engine';
import { LedgerRefusal, type Ledger } from './ledger';
import { validateConfig } from './plan';

type PlanCommand = 'queue-search' | 'unqueue-search' | 'save-search' | 'rename-search' | 'delete-search' | 'save-csv-columns';
type CommandOf<T extends Command['type']> = Extract<Command, { type: T }>;
export type PlanTable = { readonly [T in PlanCommand]: (c: CommandOf<T>) => Promise<CommandResult[T]> };

const refuse = (code: CommandError['code'], message: string): LedgerRefusal => new LedgerRefusal({ code, message });

/** An area search with the checks a search typed by hand gets. */
function areaConfig(config: RunConfig): AreaConfig {
  if (config.kind !== 'area') throw refuse('invalid', 'Only an area search can be queued or saved.');
  const errors = validateConfig(config);
  if (errors.length > 0) throw refuse('invalid', errors.join('\n'));
  return config;
}

function searchName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name === '') throw refuse('invalid', 'Please enter a name');
  if (name.length > SAVED_NAME_MAX) throw refuse('invalid', `Name exceeds ${SAVED_NAME_MAX} characters`);
  return name;
}

function columnChoice(chosen: readonly string[]): readonly string[] {
  if (chosen.length === 0) throw refuse('invalid', 'Choose at least one column');
  const known = new Set(COLUMN_HEADERS);
  const unknown = chosen.filter((h) => !known.has(h));
  if (unknown.length > 0) throw refuse('invalid', `Unknown column ${unknown.join(', ')}`);
  if (new Set(chosen).size !== chosen.length) throw refuse('invalid', 'A column is chosen twice');
  return chosen;
}

export async function readPlans(ledger: Ledger): Promise<SearchPlans> {
  const { saved, queue, choice } = await ledger.plans();
  return { saved, queue, choice, columns: COLUMN_HEADERS };
}

/** The columns an export of the places CSV uses: none given means every column. */
export async function exportColumns(ledger: Ledger): Promise<{ columns?: readonly string[] }> {
  const { choice } = await ledger.plans();
  return choice === null ? {} : { columns: choice.chosen };
}

export function planCommands({ ledger, engine, clock }: { readonly ledger: Ledger; readonly engine: Engine; readonly clock: Clock }): PlanTable {
  return {
    'queue-search': async (c) => {
      const outcome = await ledger.queueSearch(areaConfig(c.config), clock.now());
      if (outcome.tag === 'started') void engine.tick();
      return outcome;
    },
    'unqueue-search': async (c) => ({ removed: await ledger.unqueueSearch(c.id) }),
    'save-search': async (c) => ({ search: await ledger.saveSearch(searchName(c.name), areaConfig(c.config), c.replace, clock.now()) }),
    'rename-search': async (c) => ({ search: await ledger.renameSearch(c.id, searchName(c.name)) }),
    'delete-search': async (c) => ({ removed: await ledger.deleteSearch(c.id) }),
    'save-csv-columns': async (c) => ({
      choice: await ledger.saveCsvColumns(c.chosen === null ? null : { chosen: columnChoice(c.chosen), seen: COLUMN_HEADERS }),
    }),
  };
}
