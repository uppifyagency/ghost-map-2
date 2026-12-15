// Review parsers: GetLocalBoqProxy (the source) and qv9Egd (the fallback a page loads by itself).
import { reviewId, type GateResult, type PlaceKey, type ReviewDraft, type ReviewsPage } from '../contract';
import { arr, at, num, refuse, screenText, str, unwrapJson } from './classify';

type Options = { readonly placeKey: PlaceKey; readonly collectAuthorName: boolean };

const RATINGS = [1, 2, 3, 4, 5] as const;
const toRating = (v: unknown): ReviewDraft['rating'] | null => RATINGS.find((r) => r === v) ?? null;

/** Line breaks arrive as `<br>`. Nothing else is markup in these fields. */
const plain = (s: string): string => s.replace(/<br\s*\/?>/gi, '\n');

/**
 * Text of the relative date when the review was edited: then the absolute date is the edit's.
 * The only signal: `[2][1]` is null on every review older than a few weeks, edited or not (live run,
 * 14/12/2026), and no other field of the row tells edited from not (5 edited, 53 not, in the recorded pages).
 * The text is in the language of the Google session: Italian, English, German, French, Spanish,
 * Portuguese, Dutch, Polish. Anywhere in the text, since a language may put the word after the date.
 */
const EDITED = /modifica|edited|bearbeitet|geändert|modifié|editad[ao]|bewerkt|edytowan/i;

function boqReview(r: unknown, o: Options): ReviewDraft | null {
  const id = str(at(r, 5));
  const rating = toRating(at(r, 1));
  const ms = Number(at(r, 2, 2));
  if (id === null || rating === null || !Number.isSafeInteger(ms) || ms <= 0) return null;
  const relative = str(at(r, 2, 0)) ?? '';
  const edited = EDITED.test(relative);
  const replyText = str(at(r, 4, 2));
  const author = str(at(r, 3, 0));
  return {
    placeKey: o.placeKey,
    reviewId: reviewId(id),
    rating,
    text: plain(str(at(r, 27)) ?? ''),
    language: str(at(r, 26)),
    publishedAt: edited ? null : ms,
    editedAt: edited ? ms : null,
    // The source gives the reply date only as relative text ("1 mese fa").
    ownerReply: replyText === null ? null : { text: plain(replyText), at: null },
    author: o.collectAuthorName && author !== null ? { name: author } : null,
  };
}

function page(rows: readonly unknown[], token: unknown, read: (r: unknown) => ReviewDraft | null): GateResult<ReviewsPage> {
  const reviews = rows.flatMap((r) => {
    const d = read(r);
    return d === null ? [] : [d];
  });
  if (rows.length > 0 && reviews.length === 0) return refuse('parse_error', 'review rows carry no id, rating or date');
  // A token with nothing on the page would page forever.
  const next = reviews.length > 0 ? str(token) : null;
  return { ok: true, value: { reviews, next } };
}

/** `GetLocalBoqProxy`: reviews at `[1][10][2]`, next token at `[1][10][6]`. */
export function parseBoqReviews(text: string, o: Options): GateResult<ReviewsPage> {
  const root = unwrapJson(text);
  if (!root.ok) return root;
  const box = arr(at(root.value, 1, 10));
  if (box === null) return refuse('parse_error', 'BOQ [1][10] missing');
  const rows = box[2];
  if (rows === null || rows === undefined) return { ok: true, value: { reviews: [], next: null } };
  const list = arr(rows);
  if (list === null) return refuse('parse_error', 'BOQ [1][10][2] is not a list');
  return page(list, box[6], (r) => boqReview(r, o));
}

function qv9Review(row: unknown, o: Options): ReviewDraft | null {
  const r = at(row, 0);
  const id = str(at(r, 0));
  const rating = toRating(at(r, 2, 0, 0));
  const publishedUs = num(at(r, 1, 2));
  if (id === null || rating === null || publishedUs === null) return null;
  const editedUs = num(at(r, 1, 3));
  const replyText = str(at(r, 3, 14, 0, 0));
  const author = str(at(r, 1, 4, 5, 0));
  return {
    placeKey: o.placeKey,
    reviewId: reviewId(id),
    rating,
    text: plain(str(at(r, 2, 15, 0, 0)) ?? ''),
    language: str(at(r, 2, 14, 0)),
    publishedAt: Math.floor(publishedUs / 1000),
    editedAt: editedUs !== null && editedUs > publishedUs ? Math.floor(editedUs / 1000) : null,
    ownerReply: replyText === null ? null : { text: plain(replyText), at: null },
    author: o.collectAuthorName && author !== null ? { name: author } : null,
  };
}

/** `batchexecute?rpcids=qv9Egd`: length-prefixed chunks, the payload in the `wrb.fr` entry. */
export function parseQv9Reviews(text: string, o: Options): GateResult<ReviewsPage> {
  const wall = screenText(text);
  if (wall !== null) return { ok: false, ...wall };
  let inner: unknown;
  for (const line of text.split('\n')) {
    if (!line.startsWith('[')) continue;
    let chunk: unknown;
    try {
      chunk = JSON.parse(line);
    } catch {
      continue;
    }
    for (const entry of arr(chunk) ?? []) {
      const payload = at(entry, 2);
      if (at(entry, 0) !== 'wrb.fr' || at(entry, 1) !== 'qv9Egd' || typeof payload !== 'string') continue;
      try {
        inner = JSON.parse(payload);
      } catch {
        return refuse('parse_error', 'qv9Egd payload is not JSON');
      }
    }
  }
  if (inner === undefined) return refuse('parse_error', 'no qv9Egd entry');
  const rows = arr(at(inner, 2));
  if (rows === null) return at(inner, 2) === null ? { ok: true, value: { reviews: [], next: null } } : refuse('parse_error', 'qv9Egd [2] missing');
  return page(rows, at(inner, 1), (r) => qv9Review(r, o));
}
