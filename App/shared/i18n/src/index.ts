import { FALLBACK_LOCALE, LOCALES, type LocaleCode } from '@plan/config';
import type base from '../messages/en_CA.ts';
import { buildMessages } from './build.ts';
import { makeFmt, type FmtOptions } from './format.ts';
import type { Fmt } from './types.ts';

export type { Fmt, PluralForms } from './types.ts';
export { makeFmt, bcp47, type FmtOptions, type HourCycle } from './format.ts';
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
  es_ES: () => import('../messages/es_ES.ts'),
  es_MX: () => import('../messages/es_MX.ts'),
  es_AR: () => import('../messages/es_AR.ts'),
  es_CL: () => import('../messages/es_CL.ts'),
  en_CA: () => import('../messages/en_CA.ts'),
  en_US: () => import('../messages/en_US.ts'),
  en_GB: () => import('../messages/en_GB.ts'),
  fr_CA: () => import('../messages/fr_CA.ts'),
  en_IN: () => import('../messages/en_IN.ts'),
  pt_BR: () => import('../messages/pt_BR.ts'),
  pt_PT: () => import('../messages/pt_PT.ts'),
  fr_FR: () => import('../messages/fr_FR.ts'),
  it_IT: () => import('../messages/it_IT.ts'),
  hi_IN: () => import('../messages/hi_IN.ts'),
};

export interface LoadedLocale {
  locale: LocaleCode;
  fmt: Fmt;
  m: Messages;
  /** Builds the same messages with other formatting options (12 / 24 hours) without loading again */
  rebuild: (opts: FmtOptions) => LoadedLocale;
}

function built(code: LocaleCode, factory: MessagesFactory, opts: FmtOptions): LoadedLocale {
  const fmt = makeFmt(code, opts);
  return { locale: code, fmt, m: buildMessages(factory, fmt), rebuild: (next) => built(code, factory, next) };
}

export async function loadLocale(locale: LocaleCode, opts: FmtOptions = {}): Promise<LoadedLocale> {
  const code = LOADERS[locale] ? locale : FALLBACK_LOCALE;
  const mod = await LOADERS[code]();
  return built(code, mod.default, opts);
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
