/**
 * REQ_SCALE_MEASURE_NODES: the stages of the diagram (layout, index, culling, drawing stages) are
 * measured with the User Timing API (performance.mark / measure, visible in the browser's
 * performance panel as «ap:…»), and the last durations are kept for diagnostics
 * (`window.__apDiagramPerf()` in the console). Measuring never breaks the diagram: without User
 * Timing it just runs the work.
 */

export interface Measure {
  name: string;
  ms: number;
  /** Items involved (stations, tracks…) when known */
  items?: number;
}

const RECENT_MAX = 64;
const recent: Measure[] = [];

const clock = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export function recordMeasure(m: Measure): void {
  recent.push(m);
  if (recent.length > RECENT_MAX) recent.shift();
}

/** Runs `fn` as stage `name` (a mark at its start and end, and a measure between them) */
export function timed<T>(name: string, fn: () => T, items?: number): T {
  const start = `${name}:start`;
  try {
    performance.mark(start);
  } catch {
    /* no User Timing */
  }
  const t0 = clock();
  try {
    return fn();
  } finally {
    const ms = clock() - t0;
    recordMeasure({ name, ms, ...(items !== undefined ? { items } : {}) });
    try {
      performance.mark(`${name}:end`);
      performance.measure(name, start, `${name}:end`);
    } catch {
      /* no User Timing */
    }
  }
}

export const recentMeasures = (): readonly Measure[] => recent;

if (typeof window !== 'undefined') (window as unknown as { __apDiagramPerf?: () => readonly Measure[] }).__apDiagramPerf = recentMeasures;
