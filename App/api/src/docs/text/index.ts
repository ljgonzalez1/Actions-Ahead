import { en } from './en.ts';
import { es } from './es.ts';
import { ptBR } from './pt.ts';
import type { LocaleInfo } from '@plan/config';
import type { DocText } from './types.ts';

const texts: Record<LocaleInfo['language'], DocText> = { en, es, pt: ptBR };

export function docText(locale: string): DocText {
  const base = locale.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return Object.hasOwn(texts, base) ? texts[base as LocaleInfo['language']] : en;
}

export const DOC_LANGUAGES = Object.keys(texts);
export type { DocText };
