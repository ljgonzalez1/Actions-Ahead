import { useEffect, useRef } from 'react';
import { reducedMotion } from '../../lib/platform.ts';
import { lottieData, lottiePlayer, type LottieName } from '../../lib/lottie.ts';

interface Props {
  name: LottieName;
  /** Size in rem (square) */
  size?: number;
  loop?: boolean;
  className?: string;
  label?: string;
  onComplete?: () => void;
}

/**
 * A Lottie animation drawn in a worker thread (so it never competes with the page for the main
 * thread) on a canvas. With «reduce motion» the last frame is shown still. The animation is
 * decorative: where the player cannot run (no Worker or OffscreenCanvas, its files not loaded while
 * offline), the canvas stays empty and `onComplete` still runs, so nothing waits for it forever.
 */
export function Lottie({ name, size = 6, loop = false, className = '', label, onComplete }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const done = useRef(onComplete);
  done.current = onComplete;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let alive = true;
    let destroy: (() => void) | null = null;
    const finish = () => setTimeout(() => alive && done.current?.(), 0);
    void (async () => {
      try {
        const [Player, data] = await Promise.all([lottiePlayer(), lottieData(name)]);
        if (!alive) return;
        const still = reducedMotion();
        const p = new Player({ canvas, data, autoplay: !still, loop: loop && !still, workerId: 'ui', renderConfig: { autoResize: true, freezeOnOffscreen: true } });
        p.addEventListener('load', () => {
          if (still) void p.setFrame(Math.max(0, p.totalFrames - 1));
        });
        p.addEventListener('complete', () => done.current?.());
        destroy = () => void p.destroy();
        if (still) finish();
      } catch {
        // The player cannot run here: the page goes on without the animation
        if (alive) finish();
      }
    })();
    return () => {
      alive = false;
      destroy?.();
    };
  }, [name, loop]);

  return <canvas ref={ref} className={`lottie ${className}`} style={{ width: `${size}rem`, height: `${size}rem` }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

/** A small animated spinner (SVG, animated by the compositor) */
export function Busy({ label, className = '' }: { label?: string; className?: string }) {
  return (
    <svg className={`busy ${className}`} viewBox="0 0 24 24" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <circle className="busy-track" cx="12" cy="12" r="9" />
      <circle className="busy-arc" cx="12" cy="12" r="9" pathLength="100" />
    </svg>
  );
}
