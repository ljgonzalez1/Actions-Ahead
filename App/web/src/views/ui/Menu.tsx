import { MOTION } from '@plan/config';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from './Icon.tsx';
import { useLeave } from './useLeave.ts';

/** Distance kept from the edges of the screen (px) */
const EDGE = 8;
const GAP = 6;

export interface MenuItem {
  icon?: IconName;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  danger?: boolean;
  hint?: string;
  /** A separator above this item */
  divider?: boolean;
  checked?: boolean;
}

interface Props {
  /** Point (client coordinates) or the element the menu opens from */
  anchor: { x: number; y: number } | HTMLElement;
  items: MenuItem[];
  label: string;
  onClose: () => void;
  title?: string;
  children?: ReactNode;
  align?: 'start' | 'end';
}

/**
 * Popup menu: arrows move, Enter chooses, Escape or a tap outside closes. It opens sliding a little
 * out of where it comes from (down below its button, up above it) and leaves the same way, softly
 * (APP_ANIMAR_MENUS); what was chosen happens at once, while it leaves.
 */
export function Menu({ anchor, items, label, onClose, title, children, align = 'start' }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; up: boolean } | null>(null);
  const { closing, leave } = useLeave(onClose, MOTION.menuExitMs);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Its size without the opening animation (a scaled box would be measured smaller than it is)
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    let x: number;
    let y: number;
    let from: number;
    if (anchor instanceof HTMLElement) {
      const a = anchor.getBoundingClientRect();
      x = align === 'end' ? a.right - r.width : a.left;
      y = a.bottom + GAP;
      if (y + r.height > window.innerHeight - EDGE) y = Math.max(EDGE, a.top - r.height - GAP);
      from = a.top + a.height / 2;
    } else {
      x = anchor.x;
      y = anchor.y + GAP;
      from = anchor.y;
    }
    const top = Math.max(EDGE, Math.min(y, window.innerHeight - r.height - EDGE));
    // Above where it comes from: it rises from there; else it comes down
    setPos({ left: Math.max(EDGE, Math.min(x, window.innerWidth - r.width - EDGE)), top, up: top + r.height / 2 < from });
  }, [anchor, align, items.length]);

  // The first item takes the focus once the menu is placed (a hidden box cannot be focused)
  const placed = pos !== null;
  useEffect(() => {
    if (placed) ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [placed]);

  useEffect(() => {
    const outside = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      if (anchor instanceof HTMLElement && e.target instanceof Node && anchor.contains(e.target)) return;
      leave();
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', leave);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', leave);
    };
  }, [anchor, leave]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      leave();
      if (anchor instanceof HTMLElement) anchor.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const list = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])];
    const i = list.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
    list[next]?.focus();
  };

  // In the body: above the panels and dialogs, never trapped by the stacking of its opener
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      className={`menu ${pos?.up ? 'menu-up' : 'menu-down'} ${closing ? 'is-closing' : ''}`}
      style={pos ? { left: pos.left, top: pos.top, ...(closing ? { animationDuration: `${MOTION.menuExitMs}ms` } : {}) } : { visibility: 'hidden' }}
      onKeyDown={onKeyDown}
    >
      {title && <p className="menu-title">{title}</p>}
      {items.map((it, i) => (
        <div key={`${it.label}-${i}`}>
          {it.divider && <hr />}
          <button
            type="button"
            role={it.checked === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={it.checked}
            disabled={it.disabled}
            title={it.hint}
            className={it.danger ? 'menu-danger' : ''}
            onClick={() => {
              leave();
              it.onSelect();
            }}
          >
            {it.icon && <Icon name={it.icon} />}
            <span className="flex-1 text-left">{it.label}</span>
            {it.checked && <Icon name="check" />}
          </button>
        </div>
      ))}
      {children}
    </div>,
    document.body,
  );
}
