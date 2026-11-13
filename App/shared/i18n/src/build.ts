import type { Fmt } from './types.ts';

/**
 * Two sentence periods in a row. It happens when a formatted time ends with its own period
 * («10:00 a.m.» in en-CA, «10:00 a. m.» in es-AR…) right where a sentence ends.
 */
const DOUBLE_PERIOD = /(?<!\.)\.\.(?!\.)/g;

/** Final touches applied to every sentence a messages file builds */
export const polish = (text: string): string => text.replace(DOUBLE_PERIOD, '.');

/** Wraps every function of a messages object so that what it returns goes through polish() */
function wrap<T>(value: T): T {
  if (typeof value === 'function') {
    const fn = value as unknown as (...args: unknown[]) => unknown;
    const wrapped = (...args: unknown[]): unknown => {
      const out = fn(...args);
      return typeof out === 'string' ? polish(out) : out;
    };
    return wrapped as unknown as T;
  }
  if (Array.isArray(value)) return value.map((v: unknown) => wrap(v)) as unknown as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wrap(v)])) as T;
  }
  return value;
}

/** Builds the messages of one locale from its factory (the default export of a messages file) */
export function buildMessages<M>(factory: (f: Fmt) => M, fmt: Fmt): M {
  return wrap(factory(fmt));
}

/** Merge a catalogue with the fallback while keeping every supplied translation. */
export function fillMissingMessages<M>(value: M, fallback: M): M {
  const fill = (translated: unknown, original: unknown): unknown => {
    if (translated == null || translated === '' || typeof translated !== typeof original) return original;
    if (Array.isArray(original)) {
      if (!Array.isArray(translated)) return original;
      return original.map((item: unknown, index) => fill(translated[index], item));
    }
    if (original && typeof original === 'object') {
      if (Array.isArray(translated)) return original;
      const copy = translated as Record<string, unknown>;
      return Object.fromEntries(Object.entries(original).map(([key, item]) => [key, fill(Object.hasOwn(copy, key) ? copy[key] : undefined, item)]));
    }
    return translated;
  };
  return fill(value, fallback) as M;
}
