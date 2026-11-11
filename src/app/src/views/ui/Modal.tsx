import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from './Icon.tsx';
import { IconButton } from './IconButton.tsx';

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl';

interface Props {
  title: string;
  icon?: IconName;
  tone?: 'default' | 'danger';
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
  size?: ModalSize;
  /** Not closed with Escape nor by tapping outside (an operation is running) */
  locked?: boolean;
  /** On phones it takes the whole screen (long forms) */
  fullOnPhone?: boolean;
  /** Extra content in the header (tabs, a subtitle…) */
  header?: ReactNode;
  className?: string;
  bodyClassName?: string;
}

/**
 * Open dialogs, the newest last. Everything behind the newest one is «inert» (screen readers and
 * the keyboard cannot reach it) and the page behind stops scrolling.
 */
const stack: HTMLElement[] = [];

function refreshInert(): void {
  const root = document.getElementById('root');
  if (stack.length) root?.setAttribute('inert', '');
  else root?.removeAttribute('inert');
  stack.forEach((el, i) => {
    if (i < stack.length - 1) el.setAttribute('inert', '');
    else el.removeAttribute('inert');
  });
  document.documentElement.classList.toggle('modal-open', stack.length > 0);
}

export const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Modal dialog: the page behind is blurred; the focus stays inside; Escape closes; the focus goes
 * back to the element that opened it. On phones it is a bottom sheet (or the whole screen).
 */
export function Modal({ title, icon, tone = 'default', onClose, children, actions, size = 'sm', locked, fullOnPhone, header, className = '', bodyClassName = '' }: Props) {
  const { m } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    opener.current = document.activeElement;
    const el = ref.current;
    const first = el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>(FOCUSABLE);
    const me = layer.current;
    if (me) stack.push(me);
    refreshInert();
    first?.focus({ preventScroll: true });
    return () => {
      const i = me ? stack.indexOf(me) : -1;
      if (i >= 0) stack.splice(i, 1);
      refreshInert();
      if (opener.current instanceof HTMLElement && opener.current.isConnected) opener.current.focus({ preventScroll: true });
    };
  }, []);

  // Escape also works when the focus was lost (a button that became disabled under it): the
  // dialog on top closes
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || lockedRef.current || e.defaultPrevented) return;
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected) return;
      if (stack[stack.length - 1] !== layer.current) return;
      e.preventDefault();
      closeRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !locked) {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter((x) => x.offsetParent !== null);
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div ref={layer} className={`modal-layer ${fullOnPhone ? 'modal-full-phone' : ''}`} onKeyDown={onKeyDown}>
      <div className="modal-backdrop" onClick={locked ? undefined : onClose} aria-hidden="true" />
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby={titleId} className={`modal-surface modal-${size} ${className}`}>
        <div className="modal-head">
          {icon && <Icon name={icon} className={tone === 'danger' ? 'text-error' : 'text-secondary'} />}
          <h2 id={titleId} className="modal-title">
            {title}
          </h2>
          {!locked && <IconButton icon="close" label={m.a11y.closeDialog} onClick={onClose} className="modal-close" />}
        </div>
        {header}
        <div className={`modal-body scroll-area ${bodyClassName}`}>{children}</div>
        {actions && <div className="modal-actions">{actions}</div>}
      </div>
    </div>,
    document.body,
  );
}
