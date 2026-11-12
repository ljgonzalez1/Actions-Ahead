import { FALLBACK_LOCALE, type LocaleCode } from '@plan/config';
import esES from '../messages/es_ES.ts';
import esMX from '../messages/es_MX.ts';
import esAR from '../messages/es_AR.ts';
import esCL from '../messages/es_CL.ts';
import enCA from '../messages/en_CA.ts';
import enUS from '../messages/en_US.ts';
import enGB from '../messages/en_GB.ts';
import frCA from '../messages/fr_CA.ts';
import enIN from '../messages/en_IN.ts';
import ptBR from '../messages/pt_BR.ts';
import ptPT from '../messages/pt_PT.ts';
import frFR from '../messages/fr_FR.ts';
import itIT from '../messages/it_IT.ts';
import hiIN from '../messages/hi_IN.ts';
import { buildMessages } from './build.ts';
import { isLocale } from './detect.ts';
import { makeFmt, type FmtOptions, type HourCycle } from './format.ts';
import type { LoadedLocale, MessagesFactory } from './index.ts';

/** Every locale loaded at once (server side: notifications, documents, page metadata) */
const FACTORIES: Readonly<Record<LocaleCode, MessagesFactory>> = {
  es_ES: esES,
  es_MX: esMX,
  es_AR: esAR,
  es_CL: esCL,
  en_CA: enCA,
  en_US: enUS,
  en_GB: enGB,
  fr_CA: frCA,
  en_IN: enIN,
  pt_BR: ptBR,
  pt_PT: ptPT,
  fr_FR: frFR,
  it_IT: itIT,
  hi_IN: hiIN,
};

const cache = new Map<string, LoadedLocale>();

function build(locale: LocaleCode, opts: FmtOptions): LoadedLocale {
  const fmt = makeFmt(locale, opts);
  return { locale, fmt, m: buildMessages(FACTORIES[locale], fmt), rebuild: (next) => build(locale, next) };
}

/** A locale, with the 12 or 24 hours of the person when they chose one (absent: the language's own) */
export function localeSync(locale: LocaleCode, hourCycle: HourCycle | null = null): LoadedLocale {
  const code = isLocale(locale) ? locale : FALLBACK_LOCALE;
  const key = `${code}|${hourCycle ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const loaded = build(code, { hourCycle });
  cache.set(key, loaded);
  return loaded;
}
