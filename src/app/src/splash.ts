import { OFFLINE_SYNC, SPLASH } from '@plan/config';
import { lottieData, lottiePlayer } from './lib/lottie.ts';

/**
 * Start sequence. The page paints its plain background at once (the HTML itself); then this
 * small module starts the animation, drawn in a worker so it stays fluid while the site loads
 * underneath (the main code is downloaded and started in parallel). When the site is ready
 * (`window.__splash.done()`), the animation finishes its cycle, holds a moment, fades out quickly
 * and subtly, and then the background fades into the site. The site's own animations start with
 * that last fade (html[data-motion]).
 */

declare global {
  interface Window {
    __splash?: { done: () => void };
  }
}

const INTRO: [number, number] = [0, 110];
const IDLE: [number, number] = [110, 170];

const root = document.getElementById('splash');
const canvas = document.getElementById('splash-lottie') as HTMLCanvasElement | null;
let siteReady = false;
/** No animation to wait for (none, failed, or reduced motion) */
let cycleDone = false;
let finished = false;
let destroy: (() => void) | null = null;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function finish(): Promise<void> {
  if (finished) return;
  finished = true;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduce) await wait(SPLASH.holdMs);
  root?.style.setProperty('--lottie-fade', `${reduce ? 0 : SPLASH.lottieFadeMs}ms`);
  root?.style.setProperty('--bg-fade', `${reduce ? 0 : SPLASH.backgroundFadeMs}ms`);
  root?.classList.add('splash-lottie-out');
  if (!reduce) await wait(SPLASH.lottieFadeMs);
  // The site starts moving as the cover begins to fade
  document.documentElement.setAttribute('data-motion', 'on');
  root?.classList.add('splash-out');
  await wait(reduce ? 0 : SPLASH.backgroundFadeMs);
  root?.remove();
  destroy?.();
}

function maybeFinish(): void {
  if (siteReady && cycleDone) void finish();
}

window.__splash = {
  done: () => {
    siteReady = true;
    maybeFinish();
    // v0.8.3 (AP2_CARGA_RENDER): a usable view never waits for the animation's cycle longer than this
    setTimeout(() => {
      cycleDone = true;
      maybeFinish();
    }, OFFLINE_SYNC.splashExitMaxMs);
  },
};

// Never more than this: the site shows even if something is still loading
setTimeout(() => {
  siteReady = true;
  cycleDone = true;
  void finish();
}, SPLASH.maxWaitMs);

async function start(): Promise<void> {
  if (!canvas || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    cycleDone = true;
    maybeFinish();
    return;
  }
  try {
    const [Player, data] = await Promise.all([lottiePlayer(), lottieData('splash')]);
    if (finished) return;
    const p = new Player({ canvas, data, autoplay: true, loop: false, speed: SPLASH.speed, segment: INTRO, workerId: 'splash', renderConfig: { autoResize: true } });
    destroy = () => void p.destroy();
    p.addEventListener('load', () => root?.classList.add('splash-playing'));
    p.addEventListener('loadError', () => {
      cycleDone = true;
      maybeFinish();
    });
    // The intro plays once; while the site is still loading, a soft loop follows and the end of
    // every cycle is a chance to leave (the animation never stops in the middle)
    p.addEventListener('complete', () => {
      if (siteReady) {
        void finish();
        return;
      }
      void p.setSegment(IDLE[0], IDLE[1]).then(() => p.setLoop(true)).then(() => p.play());
    });
    p.addEventListener('loop', () => {
      if (siteReady) void finish();
    });
  } catch {
    cycleDone = true;
    maybeFinish();
  }
}

void start();
