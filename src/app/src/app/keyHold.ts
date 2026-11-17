/**
 * REQ_SHORTCUTS_CTRL: the key map shows while Ctrl is held ALONE, on the desktop presentation, after
 * a short wait that tells a held Ctrl from the start of a shortcut. It never shows, or hides at once,
 * when: Ctrl is released, another key joins it (a shortcut), the pointer moves or clicks, the wheel
 * turns (Ctrl+wheel zooms), the window loses the focus or the page is hidden (no keyup may ever come),
 * the presentation is the phone one (even with an external keyboard), or a node is selected (the
 * person is Ctrl-clicking nodes: owner's request). Holding Ctrl only shows the help: it never runs anything.
 *
 * Independent of the DOM: the page feeds it events (installKeyHold in the shell), a test feeds it
 * objects and fake timers.
 */

export type HoldState = 'idle' | 'waiting' | 'shown' | 'spent';

export interface HoldOptions {
  /** Wait before showing (ms) */
  delayMs: number;
  /** Pointer travel that counts as moving it (px): a trembling hand on a still mouse does not */
  moveTolerancePx: number;
  /** Whether the map must not show now (phone presentation, a node selected…) */
  suppressed: () => boolean;
  /** The key that is held: Control, and ⌘ (Meta) on Apple devices */
  holdKeys: readonly string[];
  onChange: (shown: boolean) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface HoldKeyEvent {
  key: string;
  repeat?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export class KeyHold {
  private state: HoldState = 'idle';
  private timer: unknown = null;
  private origin: { x: number; y: number } | null = null;
  private last: { x: number; y: number } | null = null;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;

  constructor(private readonly o: HoldOptions) {
    this.setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = o.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  }

  get current(): HoldState {
    return this.state;
  }

  private isHoldKey(key: string): boolean {
    return this.o.holdKeys.includes(key);
  }

  private stopTimer(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  /** Back to rest; `spent`: Ctrl is still down but this press can no longer show the map */
  private end(next: 'idle' | 'spent'): void {
    this.stopTimer();
    const wasShown = this.state === 'shown';
    this.state = next;
    if (wasShown) this.o.onChange(false);
  }

  keydown(e: HoldKeyEvent): void {
    if (this.isHoldKey(e.key)) {
      // Auto-repeat of the held key: nothing new
      if (e.repeat || this.state !== 'idle') return;
      // Ctrl together with Shift or Alt is the start of a shortcut, not a request for help
      if (e.altKey || e.shiftKey || this.o.suppressed()) {
        this.state = 'spent';
        return;
      }
      this.state = 'waiting';
      this.origin = this.last;
      this.timer = this.setTimer(() => {
        this.timer = null;
        if (this.state !== 'waiting') return;
        if (this.o.suppressed()) {
          this.state = 'spent';
          return;
        }
        this.state = 'shown';
        this.o.onChange(true);
      }, this.o.delayMs);
      return;
    }
    // Any other key: a combination (Ctrl+S…) or typing. A keydown without Ctrl means its keyup was lost
    if (this.state === 'idle') return;
    this.end(e.ctrlKey || e.metaKey ? 'spent' : 'idle');
  }

  keyup(e: HoldKeyEvent): void {
    if (this.isHoldKey(e.key)) this.end('idle');
  }

  /** The pointer moved to (x, y) (screen px) */
  pointermove(x: number, y: number): void {
    this.last = { x, y };
    if (this.state !== 'waiting' && this.state !== 'shown') return;
    const o = this.origin;
    if (o && Math.hypot(x - o.x, y - o.y) <= this.o.moveTolerancePx) return;
    if (!o) {
      // The first position seen since the press: the reference from now on
      this.origin = { x, y };
      return;
    }
    this.end('spent');
  }

  /** A click, a touch or the wheel: the person is doing something else (Ctrl+click on nodes, Ctrl+wheel zoom) */
  interrupt(): void {
    if (this.state === 'waiting' || this.state === 'shown') this.end('spent');
  }

  /** The window lost the focus or the page was hidden: the keyup may never arrive */
  reset(): void {
    this.end('idle');
  }
}
