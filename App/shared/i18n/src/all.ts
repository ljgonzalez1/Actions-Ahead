import { FALLBACK_LOCALE, type LocaleCode } from '@plan/config';
import enGB from '../messages/en_GB.ts';
import esCL from '../messages/es_CL.ts';
import ptBR from '../messages/pt_BR.ts';
import { isLocale } from './detect.ts';
import type { HourCycle } from './format.ts';
import { buildLocale, type LoadedLocale, type MessagesFactory } from './index.ts';

/** Eager catalogues for server-side notifications, documents and metadata. */
const FACTORIES: Readonly<Record<LocaleCode, MessagesFactory>> = { es_CL: esCL, en_GB: enGB, pt_BR: ptBR };
const cache = new Map<string, LoadedLocale>();

export function localeSync(locale: LocaleCode, hourCycle: HourCycle | null = null): LoadedLocale {
  const code = isLocale(locale) ? locale : FALLBACK_LOCALE;
  const key = `${code}|${hourCycle ?? ''}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const loaded = buildLocale(code, FACTORIES[code], { hourCycle }, code === FALLBACK_LOCALE ? undefined : FACTORIES[FALLBACK_LOCALE]);
  cache.set(key, loaded);
  return loaded;
}
