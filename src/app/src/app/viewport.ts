/**
 * AP2_UI_PANTALLAS: the space really visible, as CSS variables on <html>, so dialogs and bars stay
 * reachable when the on-screen keyboard opens, the phone turns or the app runs installed.
 *  --vvh   height of the visual viewport (what is visible above the keyboard), in px
 *  --kb    height covered by the keyboard (0 without it), in px
 *  data-kb="open" while the keyboard covers part of the page
 *  data-orientation="portrait" | "landscape"
 *  data-standalone   when the app runs installed (home screen, dock, app window)
 * The layout already uses dynamic viewport units and env(safe-area-inset-*) (styles/index.css);
 * these variables cover what those cannot: iOS Safari does not resize the layout for the keyboard.
 */

/** Below this many px the difference is browser chrome (address bar), not a keyboard */
export const KEYBOARD_MIN_PX = 120;

export interface ViewportVars {
  vvh: number;
  kb: number;
  keyboard: boolean;
  orientation: 'portrait' | 'landscape';
}

/** The variables for a layout viewport and a visual viewport (pure, for the tests) */
export function computeViewportVars(v: { innerWidth: number; innerHeight: number; vvHeight?: number | null; vvOffsetTop?: number | null; scale?: number | null }): ViewportVars {
  const vvh = Math.max(0, Math.round(v.vvHeight ?? v.innerHeight));
  // A pinch zoom also shrinks the visual viewport: that is not a keyboard
  const zoomed = (v.scale ?? 1) > 1.01;
  const covered = Math.max(0, Math.round(v.innerHeight - vvh - Math.max(0, v.vvOffsetTop ?? 0)));
  const keyboard = !zoomed && covered >= KEYBOARD_MIN_PX;
  return { vvh, kb: keyboard ? covered : 0, keyboard, orientation: v.innerWidth > v.innerHeight ? 'landscape' : 'portrait' };
}

let installed = false;

export function installViewportVars(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  const root = document.documentElement;
  let frame = 0;
  const apply = () => {
    frame = 0;
    const vv = window.visualViewport;
    const vars = computeViewportVars({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, vvHeight: vv?.height, vvOffsetTop: vv?.offsetTop, scale: vv?.scale });
    root.style.setProperty('--vvh', `${vars.vvh}px`);
    root.style.setProperty('--kb', `${vars.kb}px`);
    if (vars.keyboard) root.setAttribute('data-kb', 'open');
    else root.removeAttribute('data-kb');
    root.setAttribute('data-orientation', vars.orientation);
    let standalone = false;
    try {
      const nav = navigator as Navigator & { standalone?: boolean };
      standalone = window.matchMedia('(display-mode: standalone)').matches || window.matchMedia('(display-mode: window-controls-overlay)').matches || nav.standalone === true;
    } catch {
      standalone = false;
    }
    root.toggleAttribute('data-standalone', standalone);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };
  apply();
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('scroll', schedule);
  try {
    window.matchMedia('(display-mode: standalone)').addEventListener('change', schedule);
  } catch {
    /* no matchMedia */
  }
}
