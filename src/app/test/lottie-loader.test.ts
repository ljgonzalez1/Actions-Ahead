import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The loader of the Lottie player and animations keeps what it loaded, but forgets a failed load
 * (e.g. its files not reachable while offline) so the next animation tries again.
 */

const lib = vi.hoisted(() => ({ fail: true, wasm: vi.fn(), worker: vi.fn() }));
vi.mock('@lottiefiles/dotlottie-web', () => {
  if (lib.fail) throw new Error('Failed to fetch dynamically imported module');
  return { DotLottieWorker: { setWasmUrl: lib.wasm, setWorkerUrl: lib.worker } };
});

afterEach(() => {
  vi.resetModules();
});

describe('lottiePlayer', () => {
  it('a failed load is forgotten: the next call loads again and keeps what it loaded', async () => {
    const { lottiePlayer } = await import('../src/lib/lottie.ts');
    lib.fail = true;
    await expect(lottiePlayer()).rejects.toThrow();
    lib.fail = false;
    vi.resetModules();
    const again = lottiePlayer();
    const Player = await again;
    expect(Player).toBeDefined();
    expect(lib.wasm).toHaveBeenCalledTimes(1);
    expect(lib.worker).toHaveBeenCalledTimes(1);
    expect(lottiePlayer()).toBe(again);
  });
});

describe('lottieData', () => {
  it('each animation loads once and is kept', async () => {
    const { lottieData } = await import('../src/lib/lottie.ts');
    const first = lottieData('done');
    expect(lottieData('done')).toBe(first);
    expect(JSON.parse(await first)).toHaveProperty('layers');
  });
});
