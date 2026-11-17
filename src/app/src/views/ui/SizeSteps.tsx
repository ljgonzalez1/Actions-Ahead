import { TEXT_SIZE_STEPS, TEXT_SIZES, UI_SIZES, type InterfaceKind, type TextSize } from '@plan/config';
import { setPrefs } from '../../app/account.ts';
import { useStore } from '../../app/store.ts';
import type { Prefs } from '../../app/types.ts';
import { openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { useCompact } from '../shell/useCompact.ts';
import { Icon } from './Icon.tsx';

/** Size of the glyph of each step in the chooser (em of the row), smallest to largest */
const GLYPH_EM: Record<TextSize, number> = { xs: 0.8, s: 0.92, m: 1.05, l: 1.2, xl: 1.38 };

/** The text size or the interface size (REQ_UI_MOBILE_FIVE, REQ_UI_PC_FIVE): chosen separately */
export type SizeKind = 'text' | 'ui';

/** The preference of a size for a kind of screen */
export function sizePatch(what: SizeKind, kind: InterfaceKind, step: TextSize): Partial<Prefs> {
  if (what === 'text') return kind === 'phone' ? { textPhone: step } : { textDesktop: step };
  return kind === 'phone' ? { uiPhone: step } : { uiDesktop: step };
}

export function sizeValue(prefs: Prefs, what: SizeKind, kind: InterfaceKind): TextSize {
  if (what === 'text') return kind === 'phone' ? prefs.textPhone : prefs.textDesktop;
  return kind === 'phone' ? prefs.uiPhone : prefs.uiDesktop;
}

/**
 * The five steps of one size for one kind of screen. The step chosen is always marked (it is a
 * radio group: REQ_SELECTION_CURRENT), and choosing changes the screens of that kind at once.
 */
export function SizeSteps({ what, kind, showLabel = true }: { what: SizeKind; kind: InterfaceKind; showLabel?: boolean }) {
  const { m } = useI18n();
  const s = m.settings;
  const value = useStore((st) => sizeValue(st.prefs, what, kind));
  const scale = what === 'text' ? TEXT_SIZES : UI_SIZES;
  const name = what === 'text' ? s.textSize : m.sizes.uiSize;
  const device = kind === 'phone' ? s.textPhone : s.textDesktop;
  return (
    <div className="size-steps-row">
      {showLabel && <span className="size-steps-label">{name}</span>}
      <div className={`text-steps size-steps size-steps-${what}`} role="radiogroup" aria-label={`${name}: ${device}`}>
        {TEXT_SIZE_STEPS.map((step) => (
          <button key={step} type="button" role="radio" aria-checked={value === step} aria-label={s.textSizes[step]} title={s.textSizes[step]} onClick={() => setPrefs(sizePatch(what, kind, step))}>
            {what === 'text' ? (
              <span aria-hidden="true" style={{ fontSize: `${GLYPH_EM[step]}em` }}>
                A
              </span>
            ) : (
              <span aria-hidden="true" className="ui-glyph" style={{ fontSize: `${GLYPH_EM[step]}em` }} />
            )}
          </button>
        ))}
      </div>
      <span className="muted small text-size-value" aria-live="polite">
        {s.textSizes[value]}
        {value === scale[kind].default ? ` · ${s.textDefault}` : ''}
      </span>
    </div>
  );
}

/** Both sizes of one kind of screen */
function SizeBlock({ kind, here }: { kind: InterfaceKind; here: boolean }) {
  const { m } = useI18n();
  const s = m.settings;
  return (
    <div className={`text-size-row size-block ${here ? 'is-here' : ''}`}>
      <div className="text-size-head">
        <Icon name={kind === 'phone' ? 'smartphone' : 'computer'} />
        <span className="text-strong">{kind === 'phone' ? s.textPhone : s.textDesktop}</span>
        {here && <span className="chip chip-static chip-xs">{s.textThisScreen}</span>}
      </div>
      <SizeSteps what="text" kind={kind} />
      <SizeSteps what="ui" kind={kind} />
    </div>
  );
}

/**
 * The sizes in Settings (REQ_SETTINGS_MOBILE, REQ_SETTINGS_PC). The screen in use comes first, with its
 * text size and its interface size. On a computer the phone sizes are folded away (more hidden, as
 * asked); on a phone the computer sizes stay below, visible — the request about where the computer
 * sizes go is ambiguous and waits for an answer, so nothing was hidden there. Both kinds, with
 * previews, are one button away (REQ_REOPEN_SELECTION).
 */
export function SizesPanel() {
  const { m } = useI18n();
  const here: InterfaceKind = useCompact() ? 'phone' : 'desktop';
  return (
    <div className="text-size">
      <SizeBlock kind={here} here />
      {here === 'desktop' ? (
        <details className="size-other">
          <summary>
            <Icon name="smartphone" />
            <span className="flex-1">{m.sizes.phoneSizes}</span>
            <Icon name="expandMore" className="size-other-chevron" />
          </summary>
          <SizeBlock kind="phone" here={false} />
        </details>
      ) : (
        <SizeBlock kind="desktop" here={false} />
      )}
      <button type="button" className="btn btn-tonal self-start" onClick={() => openDialog({ kind: 'sizes', first: false })}>
        <Icon name="visibility" />
        {m.sizes.open}
      </button>
      <p className="field-hint">{m.settings.textHint}</p>
    </div>
  );
}
