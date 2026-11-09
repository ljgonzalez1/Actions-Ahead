import { en } from './en.ts';
import { es } from './es.ts';
import { fr } from './fr.ts';
import { hi } from './hi.ts';
import { it } from './it.ts';
import { ptBR, ptPT } from './pt.ts';
import type { DocText } from './types.ts';

/**
 * Texts of the document for assistants by base language. Regional variants (es-MX, fr-CA, en-IN…)
 * use the text of their language, except where the words themselves change (Portuguese of Portugal).
 * The names of the interface the document mentions always follow the exact locale (see uploadPath).
 */
const BY_LANGUAGE: Readonly<Record<string, DocText>> = { en, es, fr, pt: ptBR, it, hi };
const BY_LOCALE: Readonly<Record<string, DocText>> = { pt_pt: ptPT };

export function docText(locale: string): DocText {
  const norm = locale.trim().toLowerCase().replace('-', '_');
  return BY_LOCALE[norm] ?? BY_LANGUAGE[norm.split('_')[0] ?? 'en'] ?? en;
}

export const DOC_LANGUAGES = Object.keys(BY_LANGUAGE);
export type { DocText };
