import { localeLabel } from '@plan/config';
import { openDialog } from '../../app/ui.ts';
import { localeInfo, useI18n } from '../../i18n/index.ts';
import { Globe } from '../../i18n/flags.tsx';

/** The globe button: opens the language picker (on every screen) */
export function LanguageButton({ className = '', showCode = false }: { className?: string; showCode?: boolean }) {
  const { m, locale } = useI18n();
  const info = localeInfo(locale);
  const label = m.language.current({ name: localeLabel(locale).name });
  return (
    <button type="button" className={`icon-btn lang-btn ${showCode ? 'lang-btn-wide' : ''} ${className}`} aria-label={label} title={label} aria-haspopup="dialog" onClick={() => openDialog({ kind: 'language', first: false })}>
      <Globe className="icon" />
      {showCode && <span className="lang-code">{info.language.toUpperCase()}</span>}
    </button>
  );
}
