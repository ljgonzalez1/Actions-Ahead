import type { DotLottieWorker } from '@lottiefiles/dotlottie-web';
import { useEffect, useRef, useState } from 'react';
import type { IconName } from '../../lib/icons.ts';
import { lottieData, lottiePlayer, type LottieName } from '../../lib/lottie.ts';
import { reducedMotion } from '../../lib/platform.ts';
import { Icon } from './Icon.tsx';

/**
 * An icon that moves (REQ_LOTTIES): a small Lottie (scripts/lotties.mjs) drawn in the worker of the
 * interface, in the colour of the text around it (its «ink» slot), turned by `rotate` (one chevron
 * serves the four sides). The still icon `icon` is shown until the animation is ready, and stays
 * when it cannot be (reduced motion; no WebAssembly, worker or OffscreenCanvas here).
 * Each change of `play` plays `segment` [from, to] once; the icon then rests on its last frame.
 */

interface Props {
  name: LottieName;
  icon: IconName;
  segment: readonly [number, number];
  /** Plays the segment when it changes (a counter, or a state such as open / closed) */
  play: number | boolean | string;
  /** Plays the segment once as soon as the animation is ready */
  playOnReady?: boolean;
  rotate?: 0 | 90 | 180 | 270;
  className?: string;
}

/** Colour [r, g, b, a] (0–1) of a computed CSS colour such as «rgb(1 2 3 / 0.5)» or «rgba(1, 2, 3, 0.5)» */
export function slotColor(css: string): [number, number, number, number] | null {
  const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)/.exec(css);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number.parseFloat(m[4]) / 100 : Number(m[4]);
  return [Number(m[1]) / 255, Number(m[2]) / 255, Number(m[3]) / 255, Math.max(0, Math.min(1, a))];
}

const INK_SLOT = 'ink';

export function LottieIcon({ name, icon, segment, play, playOnReady = false, rotate = 0, className = '' }: Props) {
  const wrap = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<DotLottieWorker | null>(null);
  const [ready, setReady] = useState(false);
  const seg = useRef(segment);
  seg.current = segment;
  const onReady = useRef(playOnReady);
  onReady.current = playOnReady;

  useEffect(() => {
    const el = canvas.current;
    if (!el || reducedMotion()) return;
    let alive = true;
    let p: DotLottieWorker | null = null;
    // The colour of the text around the icon, again when the theme changes
    const tint = () => {
      const c = wrap.current ? slotColor(getComputedStyle(wrap.current).color) : null;
      if (c && p) void p.setColorSlot(INK_SLOT, c).catch(() => undefined);
    };
    const themes = new MutationObserver(tint);
    void (async () => {
      try {
        const [Player, data] = await Promise.all([lottiePlayer(), lottieData(name)]);
        if (!alive) return;
        p = new Player({ canvas: el, data, autoplay: false, loop: false, workerId: 'ui', renderConfig: { autoResize: true, freezeOnOffscreen: true } });
        const created = p;
        created.addEventListener('load', () => {
          if (!alive) return;
          tint();
          themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
          const [from, to] = seg.current;
          void created
            .setSegment(from, to)
            .then(() => created.setFrame(onReady.current ? from : to))
            .then(() => {
              if (!alive) return;
              player.current = created;
              setReady(true);
              if (onReady.current) void created.play();
            })
            .catch(() => undefined);
        });
      } catch {
        // The still icon stays
      }
    })();
    return () => {
      alive = false;
      themes.disconnect();
      player.current = null;
      setReady(false);
      void p?.destroy();
    };
  }, [name]);

  // A change of `play` (not the first render): the segment, once
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const p = player.current;
    if (!p) return;
    const [from, to] = seg.current;
    void p
      .setSegment(from, to)
      .then(() => p.setFrame(from))
      .then(() => p.play())
      .catch(() => undefined);
  }, [play]);

  return (
    <span ref={wrap} className={`icon lottie-icon ${ready ? 'is-ready' : ''} ${className}`} style={rotate ? { rotate: `${rotate}deg` } : undefined} aria-hidden="true">
      <Icon name={icon} className="lottie-icon-still" />
      <canvas ref={canvas} className="lottie-icon-motion" />
    </span>
  );
}
