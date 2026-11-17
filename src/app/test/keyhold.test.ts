import { FORMAT_VERSION, KEY_MAP } from '@plan/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyHold, type HoldKeyEvent } from '../src/app/keyHold.ts';

/**
 * REQ_SHORTCUTS_CTRL (and the owner's request): the key map shows only while Ctrl is held ALONE, after a
 * short wait, on the desktop presentation, and never while a step is selected. Fake clock: a short
 * Ctrl, a held Ctrl, Ctrl + another key, the pointer moving, a click, the window losing the focus
 * without a keyup, auto-repeat, and the phone presentation (even with an external keyboard).
 */

const D = KEY_MAP.holdDelayMs;
const ctrlDown: HoldKeyEvent = { key: 'Control', ctrlKey: true };
const ctrlUp: HoldKeyEvent = { key: 'Control', ctrlKey: false };

let shown: boolean[];
let suppressed: boolean;
const make = () => new KeyHold({ delayMs: D, moveTolerancePx: KEY_MAP.moveTolerancePx, holdKeys: ['Control'], suppressed: () => suppressed, onChange: (v) => shown.push(v) });

beforeEach(() => {
  vi.useFakeTimers();
  shown = [];
  suppressed = false;
});
afterEach(() => vi.useRealTimers());

describe('REQ_SHORTCUTS_CTRL · the key map gesture', () => {
  it('a short Ctrl never shows it', () => {
    const h = make();
    h.keydown(ctrlDown);
    vi.advanceTimersByTime(D - 1);
    h.keyup(ctrlUp);
    vi.advanceTimersByTime(D * 3);
    expect(shown).toEqual([]);
    expect(h.current).toBe('idle');
  });

  it('a held Ctrl shows it after the wait, and releasing it hides it at once (never pinned)', () => {
    const h = make();
    h.keydown(ctrlDown);
    vi.advanceTimersByTime(D);
    expect(shown).toEqual([true]);
    // Auto-repeat of Ctrl changes nothing
    h.keydown({ ...ctrlDown, repeat: true });
    h.keydown({ ...ctrlDown, repeat: true });
    expect(shown).toEqual([true]);
    h.keyup(ctrlUp);
    expect(shown).toEqual([true, false]);
    expect(h.current).toBe('idle');
  });

  it('Ctrl + another key is a shortcut: the wait is cancelled, and that press never shows the map', () => {
    const h = make();
    h.keydown(ctrlDown);
    vi.advanceTimersByTime(D / 2);
    h.keydown({ key: 's', ctrlKey: true });
    vi.advanceTimersByTime(D * 2);
    expect(shown).toEqual([]);
    expect(h.current).toBe('spent');
    // Still held after the shortcut: nothing until Ctrl is released and pressed again
    vi.advanceTimersByTime(D * 2);
    expect(shown).toEqual([]);
    h.keyup(ctrlUp);
    h.keydown(ctrlDown);
    vi.advanceTimersByTime(D);
    expect(shown).toEqual([true]);
  });

  it('another key while it is shown hides it at once', () => {
    const h = make();
    h.keydown(ctrlDown);
    vi.advanceTimersByTime(D);
    h.keydown({ key: 'Shift', ctrlKey: true, shiftKey: true });
    expect(shown).toEqual([true, false]);
  });

  it('Ctrl pressed together with Shift or Alt is never a request for help', () => {
    const h = make();
    h.keydown({ ...ctrlDown, shiftKey: true });
    vi.advanceTimersByTime(D * 2);
    expect(shown).toEqual([]);
  });

  it('moving the pointer cancels the wait or hides the map; a trembling hand does not', () => {
    const h = make();
    h.pointermove(100, 100);
    h.keydown(ctrlDown);
    h.pointermove(102, 101);
    vi.advanceTimersByTime(D);
    expect(shown).toEqual([true]);
    h.pointermove(140, 100);
    expect(shown).toEqual([true, false]);
    // Moving during the wait
    h.keyup(ctrlUp);
    h.keydown(ctrlDown);
    h.pointermove(300, 300);
    vi.advanceTimersByTime(D * 2);
    expect(shown).toEqual([true, false]);
  });

  it('a click, a touch or the wheel (Ctrl-click on steps, Ctrl+wheel zoom) cancels it', () => {
    const h = make();
    h.keydown(ctrlDown);
    h.interrupt();
    vi.advanceTimersByTime(D * 2);
    expect(shown).toEqual([]);
    h.keyup(ctrlUp);
    h.keydown(ctrlDown);
    vi.advanceTimersByTime(D);
    h.interrupt();
    expect(shown).toEqual([true, false]);
  });

  it('the window losing the focus (no keyup ever comes) hides it and starts again', () => {
    const h = make();
    h.keydown(ctrlDown);
    vi.advanceTimersByTime(D);
    h.reset();
    expect(shown).toEqual([true, false]);
    // A later keydown without Ctrl means the keyup was lost: back to rest, never stuck
    h.keydown(ctrlDown);
    h.keydown({ key: 'a', ctrlKey: false });
    vi.advanceTimersByTime(D * 2);
    expect(h.current).toBe('idle');
    expect(shown).toEqual([true, false]);
  });

  it(`never shows on the phone presentation, nor while a step is selected (${FORMAT_VERSION} request)`, () => {
    suppressed = true;
    const h = make();
    h.keydown(ctrlDown);
    vi.advanceTimersByTime(D * 3);
    expect(shown).toEqual([]);
    h.keyup(ctrlUp);
    // Selected while waiting: when the wait ends it does not show either
    suppressed = false;
    h.keydown(ctrlDown);
    suppressed = true;
    vi.advanceTimersByTime(D);
    expect(shown).toEqual([]);
    expect(h.current).toBe('spent');
  });

  it('holding Ctrl only shows the help: it runs nothing (no callback but the visibility)', () => {
    const calls: unknown[] = [];
    const h = new KeyHold({ delayMs: D, moveTolerancePx: 4, holdKeys: ['Control', 'Meta'], suppressed: () => false, onChange: (v) => calls.push(v) });
    h.keydown({ key: 'Meta', metaKey: true });
    vi.advanceTimersByTime(D);
    h.keyup({ key: 'Meta' });
    expect(calls).toEqual([true, false]);
  });
});
