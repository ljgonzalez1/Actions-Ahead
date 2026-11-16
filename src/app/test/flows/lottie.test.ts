// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { flush, installMatchMedia, mount, type Mounted } from './dom.ts';

/**
 * The Lottie animations are decorative: where the player cannot run (no Worker, its files not loaded
 * while offline) the page goes on without them — nothing raised, and `onComplete` still runs so no
 * screen waits for an animation forever. Where it runs, «reduce motion» shows the last frame still.
 */

interface Options {
  autoplay: boolean;
  loop: boolean;
  workerId: string;
}

const loader = vi.hoisted(() => ({
  player: (): Promise<unknown> => Promise.reject(new Error('no player configured')),
  data: (): Promise<string> => Promise.resolve('{"v":"5.7.4"}'),
}));
vi.mock('../../src/lib/lottie.ts', () => ({ lottiePlayer: () => loader.player(), lottieData: () => loader.data() }));

/** A stand-in of the worker player: records what the component asks of it */
class FakePlayer {
  static made: FakePlayer[] = [];
  readonly listeners = new Map<string, () => void>();
  readonly setFrame = vi.fn(async (_frame: number) => undefined);
  readonly destroy = vi.fn(async () => undefined);
  readonly totalFrames = 30;
  constructor(readonly options: Options) {
    FakePlayer.made.push(this);
  }
  addEventListener(type: string, fn: () => void) {
    this.listeners.set(type, fn);
  }
  fire(type: string) {
    this.listeners.get(type)?.();
  }
}

const rejections: unknown[] = [];
const onRejection = (reason: unknown) => rejections.push(reason);
let view: Mounted | null = null;
let media: ReturnType<typeof installMatchMedia>;

beforeAll(() => {
  media = installMatchMedia();
  process.on('unhandledRejection', onRejection);
  return () => process.off('unhandledRejection', onRejection);
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  FakePlayer.made = [];
  rejections.length = 0;
  media.set('(prefers-reduced-motion: reduce)', false);
});

async function show(props: { loop?: boolean; onComplete?: () => void; label?: string } = {}) {
  const { Lottie } = await import('../../src/views/ui/Lottie.tsx');
  view = await mount(createElement(Lottie, { name: 'done', ...props }));
  await flush();
  await flush();
  return view.container.querySelector('canvas');
}

describe('Lottie · where the player cannot run', () => {
  it('no Worker in this browser: the canvas stays, the animation counts as done, nothing is raised', async () => {
    loader.player = async () =>
      class {
        constructor() {
          throw new Error('Worker is not supported in this environment.');
        }
      };
    const done = vi.fn();
    const canvas = await show({ onComplete: done });
    expect(canvas).not.toBeNull();
    expect(done).toHaveBeenCalledTimes(1);
    expect(rejections).toEqual([]);
  });

  it('its files could not load (offline): the same, and nothing is raised', async () => {
    loader.player = () => Promise.reject(new Error('Failed to fetch dynamically imported module'));
    const done = vi.fn();
    await show({ onComplete: done });
    expect(done).toHaveBeenCalledTimes(1);
    expect(rejections).toEqual([]);
  });

  it('closed before the player failed: nothing runs for a screen that is gone', async () => {
    let fail: (e: Error) => void = () => undefined;
    loader.player = () => new Promise((_, reject) => (fail = reject));
    const done = vi.fn();
    await show({ onComplete: done });
    await view?.unmount();
    view = null;
    await act(async () => fail(new Error('offline')));
    await flush();
    expect(done).not.toHaveBeenCalled();
    expect(rejections).toEqual([]);
  });
});

describe('Lottie · where the player runs', () => {
  it('plays (looping when asked) in the worker of the interface and completes with the player', async () => {
    loader.player = async () => FakePlayer;
    const done = vi.fn();
    const canvas = await show({ loop: true, onComplete: done, label: 'Done' });
    expect(canvas?.getAttribute('role')).toBe('img');
    expect(canvas?.getAttribute('aria-label')).toBe('Done');
    const [p] = FakePlayer.made;
    expect(p?.options).toMatchObject({ autoplay: true, loop: true, workerId: 'ui' });
    expect(done).not.toHaveBeenCalled();
    p?.fire('complete');
    expect(done).toHaveBeenCalledTimes(1);
    await view?.unmount();
    view = null;
    expect(p?.destroy).toHaveBeenCalledTimes(1);
  });

  it('«reduce motion»: never plays nor loops, shows the last frame still and counts as done at once', async () => {
    media.set('(prefers-reduced-motion: reduce)', true);
    loader.player = async () => FakePlayer;
    const done = vi.fn();
    const canvas = await show({ loop: true, onComplete: done });
    expect(canvas?.getAttribute('aria-hidden')).toBe('true');
    const [p] = FakePlayer.made;
    expect(p?.options).toMatchObject({ autoplay: false, loop: false });
    expect(done).toHaveBeenCalledTimes(1);
    p?.fire('load');
    expect(p?.setFrame).toHaveBeenCalledWith(29);
  });

  it('closed before the player loaded: no player is made', async () => {
    let ready: (v: unknown) => void = () => undefined;
    loader.player = () => new Promise((resolve) => (ready = resolve));
    await show();
    await view?.unmount();
    view = null;
    await act(async () => ready(FakePlayer));
    await flush();
    expect(FakePlayer.made).toEqual([]);
  });
});
