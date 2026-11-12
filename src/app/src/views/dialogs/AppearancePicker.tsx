import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { setPrefs } from '../../app/account.ts';
import { useStore } from '../../app/store.ts';
import type { Theme } from '../../app/types.ts';
import { useI18n } from '../../i18n/index.ts';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from '../ui/Icon.tsx';

export const THEME_OPTIONS: ReadonlyArray<{ value: Theme; icon: IconName }> = [
  { value: 'system', icon: 'computer' },
  { value: 'light', icon: 'lightMode' },
  { value: 'dark', icon: 'darkMode' },
];

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Whether this device asks for dark now, followed live (null: the browser cannot tell) */
export function useDeviceDark(): boolean | null {
  const query = () => (typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null);
  const [dark, setDark] = useState<boolean | null>(() => query()?.matches ?? null);
  useEffect(() => {
    const mq = query();
    if (!mq) return;
    const on = () => setDark(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return dark;
}

/** The next option for an arrow key (it wraps around, as a radio group does) */
export function nextTheme(current: Theme, key: string): Theme | null {
  const i = THEME_OPTIONS.findIndex((o) => o.value === current);
  const n = THEME_OPTIONS.length;
  if (key === 'ArrowRight' || key === 'ArrowDown') return THEME_OPTIONS[(i + 1) % n]?.value ?? null;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return THEME_OPTIONS[(i - 1 + n) % n]?.value ?? null;
  if (key === 'Home') return THEME_OPTIONS[0]?.value ?? null;
  if (key === 'End') return THEME_OPTIONS[n - 1]?.value ?? null;
  return null;
}

/**
 * AP2_APARIENCIA_ICONOS: computer = follow this device, sun = light, moon = dark. A radio group
 * (one tab stop, arrows move and choose), each option with its name and, when chosen, a check and
 * the word «selected» (never the colour alone). The choice applies and is kept at once
 * (account.setPrefs → prefs.applyTheme); with «device» the page follows the system's theme live
 * (prefs.watchSystemTheme) and theme-init.js applies the kept choice before the first paint.
 */
export function AppearancePicker() {
  const { m } = useI18n();
  const t = m.areas.flows.appearance;
  const theme = useStore((s) => s.prefs.theme);
  const dark = useDeviceDark();
  const id = useId();
  const refs = useRef(new Map<Theme, HTMLButtonElement>());
  const choose = (v: Theme, focus = false) => {
    if (v !== theme) setPrefs({ theme: v });
    if (focus) refs.current.get(v)?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = nextTheme(theme, e.key);
    if (!next) return;
    e.preventDefault();
    choose(next, true);
  };
  const hint = theme === 'system' ? (dark === null ? t.systemHint : t.systemNow({ mode: dark ? t.darkWord : t.lightWord })) : theme === 'light' ? t.lightHint : t.darkHint;
  return (
    <div className="stack-xs appearance">
      <p id={`${id}-label`} className="field-label">
        {m.settings.theme}
      </p>
      <div className="appearance-group" role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`}>
        {THEME_OPTIONS.map((o) => {
          const on = theme === o.value;
          return (
            <button
              key={o.value}
              ref={(el) => {
                if (el) refs.current.set(o.value, el);
                else refs.current.delete(o.value);
              }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              className={`appearance-option ${on ? 'is-on' : ''}`}
              onClick={() => choose(o.value)}
              onKeyDown={onKey}
            >
              <Icon name={o.icon} size="1.5rem" />
              <span className="appearance-name">{m.settings.themes[o.value]}</span>
              <span className="appearance-mark" aria-hidden="true">
                {on ? (
                  <>
                    <Icon name="check" />
                    <span>{t.selected}</span>
                  </>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
      <p id={`${id}-hint`} className="field-hint" aria-live="polite">
        {hint}
      </p>
    </div>
  );
}
