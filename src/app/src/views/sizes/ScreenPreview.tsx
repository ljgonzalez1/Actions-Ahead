import { previewViewport, SCREEN_PREVIEWS, TEXT_BASE, TEXT_SIZES, UI_SIZES, type InterfaceKind, type TextSize, type UiSize } from '@plan/config';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { PreviewMock } from './PreviewMock.tsx';

/**
 * A preview of the sizes on a screen (APP_PREVIAS_PANTALLA): a small iPhone SE with Safari open, or
 * a PC of 1366 × 720. The bars of the system and of the browser are drawn and their room is taken
 * away, so the app gets only the area it would really have (SCREEN_PREVIEWS). Inside, the shell of
 * the app is drawn by the page's own CSS in a frame of its own (its rem and --tx are the sizes
 * chosen), then the whole screen is scaled to fit; «real size» shows it pixel for pixel.
 */

const SRC_DOC = '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>';
/** Highest a preview gets: rem and share of the window (the same as .sp-fit in the CSS) */
const MAX_H_REM = 34;
const MAX_H_SHARE = 0.62;

/** The sizes of a preview, as the page applies them (prefs.ts: sizeRoot), over the browser's base size */
function rootOf(kind: InterfaceKind, text: TextSize, ui: UiSize): { root: string; tx: string } {
  const t = TEXT_SIZES[kind].percent[text];
  const u = UI_SIZES[kind].percent[ui];
  return { root: `${(TEXT_BASE.browserPx * u) / 100}px`, tx: String(Math.round((t / u) * 10000) / 10000) };
}

/** The page's style sheets, copied into the frame (links are cached by the browser); a preview never moves */
function copyStyles(into: Document): void {
  for (const node of document.head.querySelectorAll('link[rel="stylesheet"], style')) into.head.appendChild(into.importNode(node, true));
  const still = into.createElement('style');
  still.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}';
  into.head.appendChild(still);
  into.documentElement.setAttribute('data-motion', '');
}

export function ScreenPreview({ kind, text, ui }: { kind: InterfaceKind; text: TextSize; ui: UiSize }) {
  const { m, fmt } = useI18n();
  const theme = useStore((s) => s.prefs.theme);
  const frame = useRef<HTMLIFrameElement>(null);
  const fit = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<Document | null>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [real, setReal] = useState(false);
  const p = SCREEN_PREVIEWS[kind];
  const vp = previewViewport(kind);

  // The room the preview has (it scales to it): the width of its box, and a height that leaves the
  // choices in view (CSS: .sp-fit max-height)
  useLayoutEffect(() => {
    const el = fit.current;
    if (!el) return;
    const read = () => {
      const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || TEXT_BASE.browserPx;
      setRoom({ w: el.clientWidth, h: Math.min(MAX_H_REM * rem, window.innerHeight * MAX_H_SHARE) });
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    window.addEventListener('resize', read);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', read);
    };
  }, []);

  // The frame's own page: the styles once, then the sizes, the theme and the room of the bars
  useEffect(() => {
    if (!doc) return;
    const html = doc.documentElement;
    const { root, tx } = rootOf(kind, text, ui);
    html.style.setProperty('--text-root', root);
    html.style.setProperty('--tx', tx);
    html.setAttribute('data-theme', document.documentElement.getAttribute('data-theme') ?? 'light');
    html.setAttribute('data-ui', kind);
    html.lang = document.documentElement.lang;
    const win = doc.defaultView;
    if (!win) return;
    // The views keep the floating bars clear (--top-h, --bottom-h), as in the app
    const measure = () => {
      const top = doc.querySelector<HTMLElement>('.topbar-holder');
      const bottom = doc.querySelector<HTMLElement>('.bnav-holder');
      html.style.setProperty('--top-h', `${Math.round(top?.offsetHeight ?? 0)}px`);
      html.style.setProperty('--bottom-h', `${Math.round(bottom?.offsetHeight ?? 0)}px`);
    };
    measure();
    const ro = new win.ResizeObserver(measure);
    for (const el of doc.querySelectorAll('.topbar-holder, .bnav-holder')) ro.observe(el);
    // Fonts arriving later change the heights too
    void doc.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [doc, kind, text, ui, theme]);

  const onLoad = () => {
    const d = frame.current?.contentDocument;
    if (!d || d === doc) return;
    copyStyles(d);
    setDoc(d);
  };

  const k = real ? 1 : room.w > 0 ? Math.min(1, room.w / p.screen.w, room.h / p.screen.h) : 0;
  const caption = m.sizes.previewArea({ w: vp.w, h: vp.h });
  const clock = fmt.time(new Date());
  const bar = (h: number, i: number, where: 'top' | 'bottom') => {
    const cls = kind === 'phone' ? (where === 'top' ? (i === 0 ? 'sp-status' : 'sp-address') : 'sp-toolbar') : where === 'top' ? 'sp-browser' : 'sp-taskbar';
    return (
      <div key={`${where}${i}`} className={`sp-bar ${cls}`} style={{ height: h }}>
        {cls === 'sp-status' && (
          <>
            <span>{clock}</span>
            <span className="sp-status-icons" />
          </>
        )}
        {(cls === 'sp-address' || cls === 'sp-browser') && <span className="sp-url">{location.host}</span>}
        {cls === 'sp-taskbar' && (
          <>
            <span className="sp-start" />
            <span className="sp-clock">{clock}</span>
          </>
        )}
      </div>
    );
  };

  return (
    <figure className={`screen-preview sp-${kind} ${real ? 'is-real' : ''}`}>
      <div className="sp-fit" ref={fit}>
        <div className="sp-box" style={{ width: Math.round(p.screen.w * k), height: Math.round(p.screen.h * k) }}>
          <div className="sp-screen" style={{ width: p.screen.w, height: p.screen.h, transform: `scale(${k})` }}>
            {p.top.map((h, i) => bar(h, i, 'top'))}
            <iframe ref={frame} className="sp-frame" title={caption} srcDoc={SRC_DOC} onLoad={onLoad} style={{ width: vp.w, height: vp.h }} tabIndex={-1} aria-hidden="true" inert />
            {p.bottom.map((h, i) => bar(h, i, 'bottom'))}
          </div>
        </div>
      </div>
      <figcaption className="sp-caption">
        <span className="min-w-0 flex-1">
          <span className="text-strong">{p.name}</span> · {caption}
        </span>
        <button type="button" className="btn btn-text btn-sm" aria-pressed={real} onClick={() => setReal((r) => !r)}>
          <Icon name={real ? 'zoomOut' : 'zoomIn'} />
          {real ? m.sizes.fitSize : m.sizes.realSize}
        </button>
      </figcaption>
      {doc && createPortal(<PreviewMock kind={kind} />, doc.body)}
    </figure>
  );
}
