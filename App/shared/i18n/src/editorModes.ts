import type { LocaleInfo } from '@plan/config';

const labels: Readonly<Record<LocaleInfo['language'], string>> = {
  en: 'Advanced editor',
  es: 'Editor avanzado',
  pt: 'Editor avançado',
  fr: 'Éditeur avancé',
  it: 'Editor avanzato',
  hi: 'उन्नत संपादक',
};

export function advancedEditorLabel(locale: string): string {
  return labels[locale.slice(0, 2) as LocaleInfo['language']] ?? labels.en;
}
