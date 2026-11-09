import type { DotLottieWorker } from '@lottiefiles/dotlottie-web';

/**
 * Lottie animations of the site (drawn by scripts/lotties.mjs). The player (WebAssembly) and its
 * worker are served by the site itself — never from a CDN — and load only when an animation is
 * first shown.
 */

export type LottieName = 'splash' | 'done' | 'empty' | 'loading' | 'chevron' | 'menu';

const DATA: Record<LottieName, () => Promise<string>> = {
  splash: () => import('../assets/lottie/splash.json?raw').then((m) => m.default),
  done: () => import('../assets/lottie/done.json?raw').then((m) => m.default),
  empty: () => import('../assets/lottie/empty.json?raw').then((m) => m.default),
  loading: () => import('../assets/lottie/loading.json?raw').then((m) => m.default),
  chevron: () => import('../assets/lottie/chevron.json?raw').then((m) => m.default),
  menu: () => import('../assets/lottie/menu.json?raw').then((m) => m.default),
};

const cache = new Map<LottieName, Promise<string>>();
export function lottieData(name: LottieName): Promise<string> {
  let p = cache.get(name);
  if (!p) {
    p = DATA[name]();
    cache.set(name, p);
  }
  return p;
}

let player: Promise<typeof DotLottieWorker> | null = null;

/** The worker-based player, configured to load its files from this site */
export function lottiePlayer(): Promise<typeof DotLottieWorker> {
  player ??= Promise.all([
    import('@lottiefiles/dotlottie-web'),
    import('@lottiefiles/dotlottie-web/dotlottie-player.wasm?url'),
    import('@lottiefiles/dotlottie-web/dotlottie.worker.js?url'),
  ]).then(([lib, wasm, worker]) => {
    lib.DotLottieWorker.setWasmUrl(wasm.default);
    lib.DotLottieWorker.setWorkerUrl(worker.default);
    return lib.DotLottieWorker;
  });
  return player;
}
