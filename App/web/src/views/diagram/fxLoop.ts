import { DIAGRAM_PERF, ZOOM } from '@plan/config';
import { drawFx, EMPTY_SCENE, PathCache, type FxColors, type FxContext, type FxResult, type FxScene } from './fx.ts';

/**
 * The loop of the canvas of effects, without the DOM (the browser gives it a context and frames;
 * a test gives fakes). The canvas sits in a stage like the SVG layers (usePanZoom): it is drawn at
 * the view the layers are drawn at, and the compositor moves it with them during a gesture, so the
 * triangles never slide off their tracks. A new view is drawn at once (in the same frame as the
 * SVG layers); the movement itself runs at DIAGRAM_PERF.fxFps, at half that rate when a frame costs
 * more than DIAGRAM_PERF.fxFrameBudgetMs on average, and stops when nothing on screen moves.
 */

/** Where the canvas is: the view (screen px of the stage = x + k × diagram px), its size (CSS px) and device pixels per px */
export interface FxStage {
  view: { x: number; y: number; k: number };
  width: number;
  height: number;
  dpr: number;
}

export interface FxState {
  /** false: everything still (reduced motion) */
  motion: boolean;
  colors: FxColors;
  /** The layout is moving (a line collapses…): nothing is drawn until it ends */
  morphing: boolean;
  /** The page is hidden: no frames */
  hidden: boolean;
}

export interface FxHost<P> {
  ctx: FxContext<P>;
  makePath: (d: string) => P;
  /** Sets the size of the canvas in device pixels */
  resize: (w: number, h: number) => void;
  frame: (cb: (t: number) => void) => number;
  cancel: (id: number) => void;
  now: () => number;
}

export class FxLoop<P> {
  private scene: FxScene = EMPTY_SCENE;
  private stage: FxStage | null = null;
  private readonly paths: PathCache<P>;
  private raf = 0;
  private last = -Infinity;
  private avgMs = 0;
  private stopped = false;
  private device = { w: 0, h: 0 };
  /** What the last frame drew (tests, diagnostics) */
  lastResult: FxResult = { animated: false, marks: 0, halos: 0 };
  frames = 0;

  constructor(
    private readonly host: FxHost<P>,
    private state: FxState,
  ) {
    this.paths = new PathCache(host.makePath);
  }

  setScene(scene: FxScene): void {
    if (scene === this.scene) return;
    this.scene = scene;
    this.paths.clear();
    this.drawNow();
  }

  /** A new view or size: drawn now (the caller is in the frame where the SVG layers are drawn too) */
  setStage(stage: FxStage): void {
    this.stage = stage;
    const w = Math.max(1, Math.round(stage.width * stage.dpr));
    const h = Math.max(1, Math.round(stage.height * stage.dpr));
    if (w !== this.device.w || h !== this.device.h) {
      this.device = { w, h };
      this.host.resize(w, h);
    }
    this.drawNow();
  }

  setState(p: Partial<FxState>): void {
    this.state = { ...this.state, ...p };
    this.drawNow();
  }

  stop(): void {
    this.stopped = true;
    if (this.raf) this.host.cancel(this.raf);
    this.raf = 0;
  }

  private drawNow(): void {
    if (this.stopped) return;
    if (this.raf) this.host.cancel(this.raf);
    this.raf = 0;
    this.draw(this.host.now());
  }

  private draw(t: number): void {
    const st = this.stage;
    if (this.stopped || !st || this.state.hidden) return;
    const { motion, morphing, colors } = this.state;
    const t0 = this.host.now();
    const res = drawFx(this.host.ctx, this.scene, { view: st.view, width: st.width, height: st.height, dpr: st.dpr, time: t, motion, flows: !morphing && st.view.k >= ZOOM.farLevel, halos: !morphing, colors }, this.paths);
    this.avgMs = this.avgMs * 0.9 + (this.host.now() - t0) * 0.1;
    this.last = t;
    this.frames++;
    this.lastResult = res;
    if (res.animated && motion && !morphing) this.raf = this.host.frame((ft) => this.tick(ft));
  }

  private tick(t: number): void {
    this.raf = 0;
    if (this.stopped) return;
    const fps = this.avgMs > DIAGRAM_PERF.fxFrameBudgetMs ? DIAGRAM_PERF.fxFps / 2 : DIAGRAM_PERF.fxFps;
    // Too early for the next frame of the movement: wait for a later one (a small margin for jitter)
    if (t - this.last < 1000 / fps - 2) {
      this.raf = this.host.frame((ft) => this.tick(ft));
      return;
    }
    this.draw(t);
  }
}
