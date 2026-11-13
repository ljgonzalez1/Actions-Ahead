/**
 * REQ_MENU_LONG_PRESS: a still finger on the space of a line or on the background opens the same
 * menu as a right click there, once. The press is cancelled when the finger lifts early, moves
 * beyond the tolerance (a pan), a second finger comes (a pinch), or the browser cancels the pointer.
 * The menu is tied to where the finger first touched. A press that opened the menu swallows what the
 * browser sends after it for the same gesture (its own contextmenu, the click/tap of the release), so
 * the menu never opens twice and the tap never also selects. Mouse and pen use the right click: only
 * touch starts a long press. Independent of the DOM (timers can be injected).
 */

export interface LongPressOptions {
  delayMs: number;
  tolerancePx: number;
  swallowMs: number;
  /** The menu for the place first touched (screen coordinates) */
  onPress: (x: number, y: number) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  now?: () => number;
}

export interface PointerLike {
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
  isPrimary?: boolean;
}

export class LongPress {
  private active: { id: number; x: number; y: number; timer: unknown } | null = null;
  private pointers = new Set<number>();
  private firedAt = -Infinity;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;
  private readonly now: () => number;
  /** Times the menu was opened (tests, diagnostics) */
  fired = 0;

  constructor(private readonly o: LongPressOptions) {
    this.setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = o.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
    this.now = o.now ?? (() => performance.now());
  }

  private cancel(): void {
    if (this.active) this.clearTimer(this.active.timer);
    this.active = null;
  }

  down(e: PointerLike): void {
    this.pointers.add(e.pointerId);
    // A second finger: a pinch, never a long press
    if (this.pointers.size > 1) {
      this.cancel();
      return;
    }
    if (e.pointerType !== 'touch') return;
    this.cancel();
    const start = { id: e.pointerId, x: e.clientX, y: e.clientY, timer: null as unknown };
    start.timer = this.setTimer(() => {
      if (this.active !== start) return;
      this.active = null;
      this.firedAt = this.now();
      this.fired++;
      this.o.onPress(start.x, start.y);
    }, this.o.delayMs);
    this.active = start;
  }

  move(e: PointerLike): void {
    const a = this.active;
    if (!a || a.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - a.x, e.clientY - a.y) > this.o.tolerancePx) this.cancel();
  }

  /** pointerup and pointercancel */
  up(e: PointerLike): void {
    this.pointers.delete(e.pointerId);
    if (this.active?.id === e.pointerId) this.cancel();
  }

  /** Whether an event that follows (contextmenu, the tap of the release) belongs to a press that already opened the menu */
  swallows(): boolean {
    return this.now() - this.firedAt <= this.o.swallowMs;
  }

  /** The gesture of this press is over (the release was swallowed): a later right click is a new one */
  consume(): void {
    this.firedAt = -Infinity;
  }

  dispose(): void {
    this.cancel();
    this.pointers.clear();
  }
}
