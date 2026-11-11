import { OFFLINE } from '@plan/config';

/**
 * Lines folded in the list of steps of the side panel (APP_COMPACTAR): only that list, on this
 * device; the diagram keeps its own folding (saved with the account).
 */

const KEY = `${OFFLINE.settingsKey}:folded-steps`;
/** Lines remembered at most (old ones are forgotten first) */
const MAX = 2000;

export function loadFolds(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[A-Za-z0-9]{1,64}$/.test(x)) : []);
  } catch {
    return new Set();
  }
}

export function saveFolds(folded: ReadonlySet<string>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...folded].slice(-MAX)));
  } catch {
    /* private mode or full storage: kept while the page is open */
  }
}
