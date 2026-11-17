import { RENDER_PHASES, type RenderPhase } from '@plan/config';

/**
 * REQ_RENDER_PHASES: a big diagram is drawn in stages, the useful structure first — line boxes,
 * sub-boxes (groups), node boxes, connections, titles, texts, thumbnails — each stage once its data is
 * ready, yielding to the browser between stages so the person can already pan, zoom, select and
 * open what is drawn. A new tab or a new plan starts again from the first stage and cancels the work
 * of the previous one; a new revision of the same view (a live change) does not: what is drawn keeps
 * its selection, focus and zoom. Each stage is measured with performance.mark/measure
 * («ap:render:<stage>», and «ap:render:usable» / «ap:render:total» from the start).
 */

export const PHASES: readonly RenderPhase[] = RENDER_PHASES.order;
export const LAST_PHASE = PHASES.length - 1;
export const phaseIndex = (p: RenderPhase): number => PHASES.indexOf(p);

export interface PhaseHost {
  /** Runs `fn` after the browser had a chance to paint and handle input (rAF + task) */
  schedule: (fn: () => void) => unknown;
  cancel: (id: unknown) => void;
  mark?: (name: string) => void;
  measure?: (name: string, start: string, end: string) => void;
}

export class PhaseRunner {
  private key: string | null = null;
  private phase = LAST_PHASE;
  private pending: unknown = null;
  private generation = 0;
  /** Stages started, in order (tests, diagnostics) */
  readonly log: Array<{ key: string; phase: RenderPhase }> = [];

  constructor(
    private readonly host: PhaseHost,
    private readonly onPhase: (phase: number) => void,
    private readonly ready: (phase: RenderPhase) => boolean = () => true,
  ) {}

  get current(): number {
    return this.phase;
  }

  get done(): boolean {
    return this.phase >= LAST_PHASE;
  }

  /** A view to draw: a new key starts again from the first stage (`staged` false: everything at once) */
  start(key: string, staged: boolean): void {
    if (key === this.key) return;
    this.cancelPending();
    this.key = key;
    this.generation++;
    if (!staged) {
      this.set(LAST_PHASE);
      return;
    }
    this.host.mark?.(`ap:render:${key}:start`);
    this.set(0);
    this.next(this.generation);
  }

  /** Data that a stage waited for arrived (thumbnails…): go on */
  poke(): void {
    if (!this.done && this.pending === null && this.key) this.next(this.generation);
  }

  /** Draw everything now (exporting the picture, the person asked for a step not yet drawn…) */
  finish(): void {
    this.cancelPending();
    if (!this.done) this.set(LAST_PHASE);
  }

  /** Stops the work; a later start (even with the same key) begins again */
  dispose(): void {
    this.cancelPending();
    this.generation++;
    this.key = null;
  }

  private cancelPending(): void {
    if (this.pending !== null) this.host.cancel(this.pending);
    this.pending = null;
  }

  private set(phase: number): void {
    const key = this.key ?? '';
    const name = PHASES[phase] ?? 'thumbs';
    this.phase = phase;
    this.log.push({ key, phase: name });
    this.onPhase(phase);
  }

  private next(gen: number): void {
    this.pending = this.host.schedule(() => {
      this.pending = null;
      // A newer view started meanwhile: this work is stale
      if (gen !== this.generation || !this.key) return;
      const key = this.key;
      const prev = PHASES[this.phase] ?? 'lanes';
      this.host.mark?.(`ap:render:${key}:${prev}`);
      this.host.measure?.(`ap:render:${prev}`, `ap:render:${key}:start`, `ap:render:${key}:${prev}`);
      if (prev === 'boxes') this.host.measure?.('ap:render:usable', `ap:render:${key}:start`, `ap:render:${key}:${prev}`);
      if (this.phase >= LAST_PHASE) {
        this.host.measure?.('ap:render:total', `ap:render:${key}:start`, `ap:render:${key}:${prev}`);
        return;
      }
      const upcoming = PHASES[this.phase + 1];
      if (upcoming && !this.ready(upcoming)) return;
      this.set(this.phase + 1);
      this.next(gen);
    });
  }
}

/** What a station draws at a stage */
export type StationDetail = 'box' | 'title' | 'text' | 'full';

export function stationDetail(phase: number): StationDetail | null {
  if (phase < phaseIndex('boxes')) return null;
  if (phase < phaseIndex('titles')) return 'box';
  if (phase < phaseIndex('texts')) return 'title';
  if (phase < phaseIndex('thumbs')) return 'text';
  return 'full';
}

export const drawsEdges = (phase: number): boolean => phase >= phaseIndex('edges');

/** The browser's scheduling: after the next paint, in a task (input is handled in between) */
export const browserPhaseHost: PhaseHost = {
  schedule: (fn) => {
    let timer = 0;
    const raf = requestAnimationFrame(() => {
      timer = window.setTimeout(fn, 0);
    });
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  },
  cancel: (id) => {
    if (typeof id === 'function') (id as () => void)();
  },
  mark: (name) => {
    try {
      performance.mark(name);
    } catch {
      /* no User Timing */
    }
  },
  measure: (name, start, end) => {
    try {
      performance.measure(name, start, end);
    } catch {
      /* a mark was cleared */
    }
  },
};
