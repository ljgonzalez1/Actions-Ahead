import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { startPractice } from '../../app/practice.ts';
import { finishTutorial } from '../../app/setup.ts';
import { useStore } from '../../app/store.ts';
import { closeDialog, openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { useCompact } from '../shell/useCompact.ts';
import { Icon } from '../ui/Icon.tsx';

/**
 * The tutorial (REQ_TUTORIAL): a short tour of the app for new people, step by step, each step
 * pointing at the part of the screen it talks about (the rest is dimmed). It opens by itself once,
 * after the language and the sizes of a new account, and again from Settings or the account menu.
 * One step explains how an AI assistant can write the plan (and what to do when it answers with
 * text instead of a file); the last one offers the optional practice (app/practice.ts), which can
 * be repeated from Settings. Keyboard: → or Enter next, ← back, Escape leaves.
 */

type StepKey = 'welcome' | 'add' | 'ai' | 'tabs' | 'views' | 'steps' | 'map' | 'notes' | 'settings' | 'done' | 'practice';

interface TourStep {
  key: StepKey;
  icon: IconName;
  /** What it points at, on computers and on phones (none: a card in the middle) */
  target?: { desktop: string; phone: string };
}

const STEPS: readonly TourStep[] = [
  { key: 'welcome', icon: 'route' },
  { key: 'add', icon: 'add', target: { desktop: '.topbar-add', phone: '.bnav-fab' } },
  { key: 'ai', icon: 'smartToy', target: { desktop: '.rail [data-section="ai"]', phone: '.topbar [data-menu]' } },
  { key: 'tabs', icon: 'folder', target: { desktop: '.topbar .tabbar-row', phone: '.topbar-wrap > .tabbar-row' } },
  { key: 'views', icon: 'board', target: { desktop: '.rail .rail-group', phone: '.bnav' } },
  { key: 'steps', icon: 'checklist', target: { desktop: '.rail [data-section="next"]', phone: '.bnav [data-section="next"]' } },
  { key: 'map', icon: 'zoomIn', target: { desktop: '.map-controls', phone: '.map-controls' } },
  { key: 'notes', icon: 'note', target: { desktop: '.rail [data-section="notes"]', phone: '.topbar [data-menu]' } },
  { key: 'settings', icon: 'settings', target: { desktop: '.rail [data-section="settings"]', phone: '.topbar [data-menu]' } },
  { key: 'done', icon: 'celebration' },
  { key: 'practice', icon: 'school' },
];

/** Room around the part of the screen pointed at, and between it and the card (px) */
const HALO = 6;
const GAP = 12;
const EDGE = 12;

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

function boxOf(selector: string | undefined): Box | null {
  if (!selector) return null;
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { top: r.top - HALO, left: r.left - HALO, width: r.width + 2 * HALO, height: r.height + 2 * HALO };
}

export default function Tutorial({ first }: { first: boolean }) {
  const { m } = useI18n();
  const compact = useCompact();
  const empty = useStore((s) => !!s.data && s.data.document.lines.length === 0);
  const [i, setI] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [card, setCard] = useState<{ top: number; left: number } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const step = STEPS[i] ?? STEPS[0]!;
  const t = m.tutorial;
  const last = i === STEPS.length - 1;

  // Pointing at the part of the screen of this step (again when the window changes)
  const place = useCallback(() => {
    const b = boxOf(step.target?.[compact ? 'phone' : 'desktop']);
    setBox(b);
    const c = cardRef.current;
    if (!c) return;
    const w = c.offsetWidth;
    const h = c.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (!b) {
      setCard({ top: Math.max(EDGE, (vh - h) / 2), left: Math.max(EDGE, (vw - w) / 2) });
      return;
    }
    // Below when it fits, else above, else beside; always inside the window
    let top = b.top + b.height + GAP;
    if (top + h > vh - EDGE) top = b.top - GAP - h;
    if (top < EDGE) top = Math.min(vh - h - EDGE, Math.max(EDGE, b.top + b.height / 2 - h / 2));
    let left = b.left + b.width / 2 - w / 2;
    if (top + h > b.top && top < b.top + b.height) left = b.left + b.width + GAP + w <= vw - EDGE ? b.left + b.width + GAP : b.left - GAP - w;
    setCard({ top, left: Math.min(vw - w - EDGE, Math.max(EDGE, left)) });
  }, [step, compact]);

  useLayoutEffect(() => {
    place();
    const raf = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
    };
  }, [place]);

  // The app behind cannot be used while the tour is open; the focus goes to the card
  useEffect(() => {
    const root = document.getElementById('root');
    root?.setAttribute('inert', '');
    return () => root?.removeAttribute('inert');
  }, []);
  useEffect(() => {
    cardRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }, [i]);

  const leave = useCallback(() => {
    if (first) finishTutorial();
    closeDialog();
  }, [first]);
  const go = useCallback((d: number) => setI((x) => Math.min(STEPS.length - 1, Math.max(0, x + d))), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        leave();
      } else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go, leave]);

  const text = t.steps[step.key];
  const body = typeof text.body === 'function' ? text.body({ main: m.tabs.main }) : text.body;
  const points: readonly string[] = 'points' in text ? text.points : [];
  return createPortal(
    <div className="tour-layer" role="presentation">
      {box ? <div className="tour-hole" style={{ top: box.top, left: box.left, width: box.width, height: box.height }} aria-hidden="true" /> : <div className="tour-veil" aria-hidden="true" />}
      <div ref={cardRef} className={`tour-card glass-strong ${card ? '' : 'is-measuring'}`} style={card ?? undefined} role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
        <p className="tour-kicker">
          <Icon name={step.icon} />
          <span>{t.of({ n: i + 1, total: STEPS.length })}</span>
        </p>
        <h2 id="tour-title" className="tour-title">
          {text.title}
        </h2>
        <p id="tour-body" className="tour-body">
          {body}
        </p>
        {points.length > 0 && (
          <ul className="tour-points">
            {points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <div className="tour-dots" aria-hidden="true">
          {STEPS.map((s, k) => (
            <span key={s.key} className={k === i ? 'is-on' : ''} />
          ))}
        </div>
        <div className="tour-actions">
          {last ? (
            <button type="button" className="btn btn-text btn-sm" onClick={leave}>
              {t.notNow}
            </button>
          ) : (
            <button type="button" className="btn btn-text btn-sm" onClick={leave}>
              {t.skip}
            </button>
          )}
          <span className="flex-1" />
          {i > 0 && (
            <button type="button" className="btn btn-text btn-sm" onClick={() => go(-1)}>
              <Icon name="chevronLeft" />
              {m.common.back}
            </button>
          )}
          {last ? (
            <>
              {empty && (
                <button
                  type="button"
                  className="btn btn-tonal btn-sm"
                  onClick={() => {
                    leave();
                    openDialog({ kind: 'wizard', mode: 'line', line: null });
                  }}
                >
                  <Icon name="wand" />
                  {t.firstLine}
                </button>
              )}
              <button
                type="button"
                className="btn btn-filled btn-sm"
                onClick={() => {
                  leave();
                  startPractice();
                }}
                data-autofocus
              >
                <Icon name="school" />
                {t.practiceStart}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-filled btn-sm" onClick={() => go(1)} data-autofocus>
              {m.common.next}
              <Icon name="chevronRight" />
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
