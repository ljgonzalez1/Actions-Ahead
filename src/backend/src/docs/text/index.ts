import type { LocaleCode } from '@plan/config';
import { enGB, enUS } from './en.ts';
import { es } from './es.ts';
import { fr } from './fr.ts';
import { pt } from './pt.ts';
import type { Words } from './types.ts';

/**
 * Words of the examples by locale of v0.8.3 (es-CL, en-GB, en-US, fr-CA, pt-BR). The exact locale wins (en-GB
 * people get the British words), then the language; an unknown language falls back to American English.
 * The instructions themselves are always English (tech.ts).
 */
const BY_LOCALE: Readonly<Partial<Record<LocaleCode, Words>>> = { en_GB: enGB, en_US: enUS, es_CL: es, fr_CA: fr, pt_BR: pt };
const BY_LANGUAGE: Readonly<Record<string, Words>> = { en: enUS, es, fr, pt };

export function wordsFor(locale: string): Words {
  const norm = locale.trim().replace('-', '_');
  const [lang = 'en', region = ''] = norm.split('_');
  const exact = BY_LOCALE[`${lang.toLowerCase()}_${region.toUpperCase()}` as LocaleCode];
  return exact ?? BY_LANGUAGE[lang.toLowerCase()] ?? enUS;
}

export const WORD_SETS: readonly Words[] = [enUS, enGB, es, fr, pt];
export type { Words };
