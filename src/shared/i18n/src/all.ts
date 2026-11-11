import type { LocaleCode } from '@plan/config';
import enGB from '../messages/en_GB.ts';
import enUS from '../messages/en_US.ts';
import esCL from '../messages/es_CL.ts';
import frCA from '../messages/fr_CA.ts';
import ptBR from '../messages/pt_BR.ts';
import { buildMessages } from './build.ts';
import { makeFmt, type FmtOptions, type HourCycle } from './format.ts';
import type { LoadedLocale, MessagesFactory } from './index.ts';

/** Every locale loaded at once (server side: notifications, documents, page metadata) */
const FACTORIES: Readonly<Record<LocaleCode, MessagesFactory>> = {
  es_CL: esCL,
  en_GB: enGB,
  en_US: enUS,
  fr_CA: frCA,
  pt_BR: ptBR,
};

const cache = new Map<string, LoadedLocale>();

function build(locale: LocaleCode, opts: FmtOptions): LoadedLocale {
  const fmt = makeFmt(locale, opts);
  return { locale, fmt, m: buildMessages(FACTORIES[locale], fmt), rebuild: (next) => build(locale, next) };
}

/** A locale, with the 12 or 24 hours of the person when they chose one (absent: the language's own) */
export function localeSync(locale: LocaleCode, hourCycle: HourCycle | null = null): LoadedLocale {
  const key = `${locale}|${hourCycle ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const loaded = build(locale, { hourCycle });
  cache.set(key, loaded);
  return loaded;
}
