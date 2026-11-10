import { FALLBACK_LOCALE, LOCALES, type LocaleCode } from '@plan/config';
import type base from '../messages/en_GB.ts';
import { buildMessages, fillMissingMessages } from './build.ts';
import { isLocale } from './detect.ts';
import { makeFmt, type FmtOptions } from './format.ts';
import type { Fmt } from './types.ts';

export type { Fmt, PluralForms } from './types.ts';
export { makeFmt, bcp47, formatReminderWhen, type FmtOptions, type HourCycle } from './format.ts';
export { buildMessages, polish } from './build.ts';
export * from './detect.ts';
export { importMessages } from './import.ts';
export { assistantSuggestions } from './assistantSuggestions.ts';

/** Every messages file has exactly these keys (the type comes from the English file) */
export type Messages = ReturnType<typeof base>;
export type MessagesFactory = (f: Fmt) => Messages;

/**
 * One loader per locale: bundlers turn each into its own chunk, so the browser only downloads
 * the language it shows.
 */
export const LOADERS: Readonly<Record<LocaleCode, () => Promise<{ default: MessagesFactory }>>> = {
  es_CL: () => import('../messages/es_CL.ts'),
  en_GB: () => import('../messages/en_GB.ts'),
  pt_BR: () => import('../messages/pt_BR.ts'),
};

export interface LoadedLocale {
  locale: LocaleCode;
  fmt: Fmt;
  m: Messages;
  /** Builds the same messages with other formatting options (12 / 24 hours) without loading again */
  rebuild: (opts: FmtOptions) => LoadedLocale;
}

export function buildLocale(code: LocaleCode, factory: MessagesFactory, opts: FmtOptions, fallback?: MessagesFactory): LoadedLocale {
  const fmt = makeFmt(code, opts);
  const translated = buildMessages(factory, fmt);
  const m = fallback ? fillMissingMessages(translated, buildMessages(fallback, makeFmt(FALLBACK_LOCALE, opts))) : translated;
  return { locale: code, fmt, m, rebuild: (next) => buildLocale(code, factory, next, fallback) };
}

export async function loadLocale(locale: LocaleCode, opts: FmtOptions = {}): Promise<LoadedLocale> {
  if (!isLocale(locale) || locale === FALLBACK_LOCALE) {
    const { default: english } = await LOADERS[FALLBACK_LOCALE]();
    return buildLocale(FALLBACK_LOCALE, english, opts);
  }
  const [{ default: factory }, { default: english }] = await Promise.all([LOADERS[locale](), LOADERS[FALLBACK_LOCALE]()]);
  return buildLocale(locale, factory, opts, english);
}

export const LOCALE_LIST = LOCALES;

export { v8Messages } from './v8.ts';
export { correctionMessages } from './correction.ts';
export { decisionMessages } from './decisions.ts';
export { groupMessages } from './groups.ts';
export { advancedEditorLabel } from './editorModes.ts';
export { accountMessages } from './account.ts';
export { landingMessages } from './landing.ts';

export { installMessages } from './install.ts';
export { navigationMessages } from './navigation.ts';
