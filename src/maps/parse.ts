// Parsers for the search list and the place detail. Each classifies before it trusts.
import type { GateResult, PlacePatch } from '../contract';
import { arr, at, refuse, unwrapJson } from './classify';
import { readPlace } from './place';

/**
 * The places of a `/search?tbm=map` body, or of the page's initial-state payload,
 * which has the same shape. `[64]` absent is a real end of list (zero places);
 * a root that is not the search shape is a parse error.
 */
export function parseSearch(text: string): GateResult<readonly PlacePatch[]> {
  const root = unwrapJson(text);
  if (!root.ok) return root;
  const top = arr(root.value);
  if (top === null || top.length < 65 || typeof at(top, 0, 0) !== 'string') return refuse('parse_error', 'not a search response');
  const rows = top[64];
  if (rows === null || rows === undefined) return { ok: true, value: [] };
  const list = arr(rows);
  if (list === null) return refuse('parse_error', 'search [64] is not a list');
  const places = list.flatMap((row) => {
    const p = readPlace(at(row, 1));
    return p === null ? [] : [p];
  });
  if (list.length > 0 && places.length === 0) return refuse('parse_error', 'search rows carry no place id');
  return { ok: true, value: places };
}

/** The place of a `/maps/preview/place` body, at `[6]`. */
export function parseDetail(text: string): GateResult<PlacePatch> {
  const root = unwrapJson(text);
  if (!root.ok) return root;
  const place = readPlace(at(root.value, 6));
  return place === null ? refuse('parse_error', 'detail [6] is not a place') : { ok: true, value: place };
}
