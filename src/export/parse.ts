// A small parser kit for `unknown` input. A parser returns the typed value or throws ParseFail.

export class ParseFail extends Error {}

export type Parser<T> = (v: unknown) => T;

const fail = (what: string): never => {
  throw new ParseFail(what);
};

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const str: Parser<string> = (v) => (typeof v === 'string' ? v : fail('expected string'));
export const nonEmpty: Parser<string> = (v) => (typeof v === 'string' && v !== '' ? v : fail('expected non-empty string'));
export const num: Parser<number> = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : fail('expected number'));
export const int: Parser<number> = (v) => (Number.isSafeInteger(v) && typeof v === 'number' && v >= 0 ? v : fail('expected count'));

export const nullable =
  <T>(p: Parser<T>): Parser<T | null> =>
  (v) =>
    v === null ? null : p(v);

export const arrayOf =
  <T>(p: Parser<T>): Parser<readonly T[]> =>
  (v) =>
    Array.isArray(v) ? v.map(p) : fail('expected array');

export const oneOf =
  <const T extends readonly (string | number)[]>(...allowed: T): Parser<T[number]> =>
  (v) => {
    const hit = allowed.find((a) => a === v);
    return hit === undefined ? fail(`expected one of ${allowed.join(', ')}`) : hit;
  };

/** A key of `table`, such as a code of a fixed list. Inherited keys are not keys. */
export const keyOf =
  <T extends Readonly<Record<string, unknown>>>(table: T): Parser<keyof T & string> =>
  (v) => {
    const own = (k: unknown): k is keyof T & string => typeof k === 'string' && Object.hasOwn(table, k);
    return own(v) ? v : fail('expected a listed code');
  };

/** Brand parsers from src/contract/ids.ts return null on bad input. */
export const branded =
  <T>(p: (v: unknown) => T | null): Parser<T> =>
  (v) => {
    const out = p(v);
    return out === null ? fail('bad id') : out;
  };

type Shape = Record<string, Parser<unknown>>;
type Parsed<S extends Shape> = { readonly [K in keyof S]: ReturnType<S[K]> };

/** Every key of the shape is required. Keys outside the shape are ignored, never copied. */
export const object =
  <S extends Shape>(shape: S): Parser<Parsed<S>> =>
  (v) => {
    if (!isRecord(v)) return fail('expected object');
    const out: Record<string, unknown> = {};
    for (const [k, p] of Object.entries(shape)) {
      if (!Object.hasOwn(v, k)) fail(`missing ${k}`);
      out[k] = p(v[k]);
    }
    return out as Parsed<S>;
  };
