import { useEffect, useRef } from 'react';
import type { FxColors, FxScene } from './fx.ts';
import { FxLoop } from './fxLoop.ts';
import type { PanZoomApi } from './usePanZoom.ts';

/**
 * The canvas of effects in the page (fxLoop.ts does the drawing and the timing). It follows the
 * view the layers are drawn at (each commit of usePanZoom, in the same frame), the size of the
 * screen, the theme, reduced motion, the page being hidden and the layout moving. A canvas that
 * gives no 2D context, or loses it, calls `onUnavailable`: the SVG draws the effects again.
 */

/** Device pixels per CSS pixel at most (thin moving shapes do not need more, and it saves memory) */
const MAX_DPR = 2;

/** The colours of the effects, as the theme has them now */
function resolveColors(root: HTMLElement): FxColors {
  const probe = document.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none';
  root.appendChild(probe);
  const read = (name: string, fallback: string): string => {
    probe.style.color = fallback;
    probe.style.color = `var(${name}, ${fallback})`;
    return getComputedStyle(probe).color || fallback;
  };
  const primary = read('--md-primary', '#3f51b5');
  const out: FxColors = { flow: read('--line-ink', '#ffffff'), plain: primary, next: primary, upcoming: read('--st-warn', '#b26a00'), roadblock: read('--md-error', '#b3261e') };
  probe.remove();
  return out;
}

export function useFxCanvas(canvasRef: React.RefObject<HTMLCanvasElement | null>, rootRef: React.RefObject<HTMLElement | null>, api: PanZoomApi, scene: FxScene, enabled: boolean, onUnavailable: () => void): void {
  const sceneRef = useRef(scene);
  sceneRef.current = scene;
  const unavailableRef = useRef(onUnavailable);
  unavailableRef.current = onUnavailable;
  const loopRef = useRef<FxLoop<Path2D> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) {
      unavailableRef.current();
      return;
    }
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const loop = new FxLoop<Path2D>(
      {
        ctx,
        makePath: (d) => new Path2D(d),
        resize: (w, h) => {
          canvas.width = w;
          canvas.height = h;
        },
        frame: (cb) => requestAnimationFrame(cb),
        cancel: (id) => cancelAnimationFrame(id),
        now: () => performance.now(),
      },
      { motion: !motionQuery.matches, colors: resolveColors(root), morphing: root.classList.contains('is-animating'), hidden: document.hidden },
    );
    loopRef.current = loop;
    loop.setScene(sceneRef.current);

    // The stage of the canvas: the screen plus the room of the stages, at the view the layers are drawn at
    const place = () => {
      const r = root.getBoundingClientRect();
      const c = api.committed();
      const p = api.pad();
      loop.setStage({ view: { x: c.x + p.x, y: c.y + p.y, k: c.k }, width: r.width + 2 * p.x, height: r.height + 2 * p.y, dpr: Math.min(MAX_DPR, window.devicePixelRatio || 1) });
    };
    place();
    const offCommit = api.subscribeCommit(place);
    const onTheme = () => loop.setState({ colors: resolveColors(root) });
    const themeObserver = new MutationObserver(onTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    darkQuery.addEventListener('change', onTheme);
    // The layout moving (animate.ts marks the screen of the diagram with «is-animating»)
    let morphing = root.classList.contains('is-animating');
    const classObserver = new MutationObserver(() => {
      const now = root.classList.contains('is-animating');
      if (now !== morphing) {
        morphing = now;
        loop.setState({ morphing });
      }
    });
    classObserver.observe(root, { attributes: true, attributeFilter: ['class'] });
    const onMotion = () => loop.setState({ motion: !motionQuery.matches });
    motionQuery.addEventListener('change', onMotion);
    const onVisible = () => loop.setState({ hidden: document.hidden });
    document.addEventListener('visibilitychange', onVisible);
    // A lost context (GPU reset, memory): the SVG takes the effects back
    const onLost = (e: Event) => {
      e.preventDefault();
      loop.stop();
      unavailableRef.current();
    };
    canvas.addEventListener('contextlost', onLost);

    return () => {
      loop.stop();
      loopRef.current = null;
      offCommit();
      themeObserver.disconnect();
      classObserver.disconnect();
      darkQuery.removeEventListener('change', onTheme);
      motionQuery.removeEventListener('change', onMotion);
      document.removeEventListener('visibilitychange', onVisible);
      canvas.removeEventListener('contextlost', onLost);
    };
  }, [enabled, canvasRef, rootRef, api]);

  // A new plan, evaluation or layout
  useEffect(() => {
    loopRef.current?.setScene(scene);
  }, [scene]);
}
