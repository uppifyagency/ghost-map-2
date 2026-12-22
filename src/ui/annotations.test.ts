// What the panel checks before it writes a contact status, note or tag, and how it keeps a note being typed.
import { describe, expect, it } from 'vitest';
import { ANNOTATION_LIMITS, placeKeyFromCid, type PlaceKey } from '../contract';
import { keepShown, noteDrafts, noteExcess, tagProblem, tagProblemText, type DraftStore } from './annotations';

const key = (n: number): PlaceKey => {
  const k = placeKeyFromCid(String(n));
  if (k === null) throw new Error('key');
  return k;
};

describe('limits the user can act on', () => {
  it('a tag must have text, fit the length, and fit on a business that is not full', () => {
    const full = Array.from({ length: ANNOTATION_LIMITS.tags }, (_, i) => `t${i}`);
    expect(tagProblem('   ', [])).toBe('empty');
    expect(tagProblem('x'.repeat(ANNOTATION_LIMITS.tagChars + 1), [])).toBe('long');
    expect(tagProblem(` ${'x'.repeat(ANNOTATION_LIMITS.tagChars)} `, [])).toBeNull();
    expect(tagProblem('new', full)).toBe('full');
    expect(tagProblem('T3', full)).toBeNull();
    expect(tagProblemText('full', 'en')).toBe('A business can have up to 20 tags. Remove one first.');
    expect(tagProblemText('long', 'it')).toContain('40');
  });

  it('a note is measured as the worker measures it, trimmed', () => {
    expect(noteExcess(`  ${'a'.repeat(ANNOTATION_LIMITS.noteChars)}  `)).toBe(0);
    expect(noteExcess('a'.repeat(ANNOTATION_LIMITS.noteChars + 7))).toBe(7);
  });
});

describe('selection', () => {
  it('keeps only the businesses the filter still shows, and says how many it dropped', () => {
    const r = keepShown(new Set([key(1), key(2), key(3)]), [key(3), key(1), key(9)]);
    expect([...r.kept].sort()).toEqual([key(1), key(3)].sort());
    expect(r.dropped).toBe(1);
    expect(keepShown(new Set(), [key(1)]).dropped).toBe(0);
  });
});

describe('unsaved notes', () => {
  const memory = (): DraftStore & { readonly items: Map<string, string> } => {
    const items = new Map<string, string>();
    return { items, getItem: (k) => items.get(k) ?? null, setItem: (k, v) => void items.set(k, v), removeItem: (k) => void items.delete(k), key: (i) => [...items.keys()][i] ?? null, get length() { return items.size; } };
  };

  it('outlive the editor that wrote them, until saved or discarded', () => {
    const store = memory();
    noteDrafts(store).write(key(1), 'Call back on Monday', '');
    expect(noteDrafts(store).read(key(1))).toBe('Call back on Monday');
    expect(noteDrafts(store).read(key(2))).toBeNull();
    noteDrafts(store).clear(key(1));
    expect(noteDrafts(store).read(key(1))).toBeNull();
  });

  it('typing back the saved text is not a draft', () => {
    const store = memory();
    const d = noteDrafts(store);
    d.write(key(1), 'Saved note ', 'Saved note');
    expect(d.read(key(1))).toBeNull();
    d.write(key(1), 'Saved note, more', 'Saved note');
    d.write(key(1), 'Saved note', 'Saved note');
    expect(store.items.size).toBe(0);
  });

  it('all go with the archive, and nothing else in the storage does', () => {
    const store = memory();
    store.setItem('other', 'kept');
    for (const n of [1, 2, 3]) noteDrafts(store).write(key(n), `note ${n}`, '');
    noteDrafts(store).clearAll();
    expect([...store.items]).toEqual([['other', 'kept']]);
  });

  it('without storage nothing breaks', () => {
    const d = noteDrafts(null);
    d.write(key(1), 'x', '');
    expect(d.read(key(1))).toBeNull();
  });
});

it('the worker’s limit refusals read in Italian too', async () => {
  const { errorText } = await import('./i18n');
  expect(errorText('A business can have up to 20 tags.', 'it')).toBe('Un’attività può avere al massimo 20 etichette.');
  expect(errorText('a tag holds up to 40 characters', 'it')).toBe('Un’etichetta può avere al massimo 40 caratteri.');
});
