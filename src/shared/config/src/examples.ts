/**
 * The example plans of data/examples, one folder per language (AP2_DOC_SCHEMA): the same plans in
 * Spanish (es), English (en) and Portuguese (pt). The Spanish folder name is the identity of an
 * example; each language names its folder in its own words. The prompt.docx of an example is
 * written in its language's locale. «la-marea-inversa» (the owner's original demo, 1,503 steps, a
 * scale test) exists in Spanish only.
 */
export type ExampleLanguage = 'es' | 'en' | 'pt';

export const EXAMPLE_LANGUAGES: readonly ExampleLanguage[] = ['es', 'en', 'pt'];

/** The locale of the prompt.docx of each language's examples (English with the UK flag) */
export const EXAMPLE_LOCALE: Readonly<Record<ExampleLanguage, string>> = { es: 'es-CL', en: 'en-GB', pt: 'pt-BR' };

/** The folder of every example in each language (absent: not in that language) */
export const EXAMPLE_FOLDERS: Readonly<Record<string, Readonly<Partial<Record<ExampleLanguage, string>>>>> = {
  'actualizar-sin-borrar': { es: 'actualizar-sin-borrar', en: 'update-without-deleting', pt: 'atualizar-sem-apagar' },
  'ahorro-matricula': { es: 'ahorro-matricula', en: 'saving-for-tuition', pt: 'poupanca-matricula' },
  'bloqueo-sala': { es: 'bloqueo-sala', en: 'room-blocking', pt: 'bloqueio-sala' },
  'cajas-mudanza': { es: 'cajas-mudanza', en: 'moving-boxes', pt: 'caixas-mudanca' },
  'demo-juan-pablo': { es: 'demo-juan-pablo', en: 'demo-juan-pablo', pt: 'demo-juan-pablo' },
  'entrega-en-partes': { es: 'entrega-en-partes', en: 'delivery-in-parts', pt: 'entrega-em-partes' },
  'la-marea-inversa': { es: 'la-marea-inversa' },
  'lanzamiento-app': { es: 'lanzamiento-app', en: 'app-launch', pt: 'lancamento-app' },
  'meta-caminar': { es: 'meta-caminar', en: 'walking-goal', pt: 'meta-caminhada' },
  mudanza: { es: 'mudanza', en: 'moving-house', pt: 'mudanca' },
  'organizar-conferencia': { es: 'organizar-conferencia', en: 'organising-a-conference', pt: 'organizar-conferencia' },
  'postulacion-magister': { es: 'postulacion-magister', en: 'masters-application', pt: 'candidatura-mestrado' },
  'remodelacion-cocina': { es: 'remodelacion-cocina', en: 'kitchen-renovation', pt: 'reforma-cozinha' },
  'viaje-rutas': { es: 'viaje-rutas', en: 'trip-routes', pt: 'viagem-rotas' },
};

/** The identity of the example in `folder` of `lang` (null: not an example of that language) */
export function exampleIdOf(lang: ExampleLanguage, folder: string): string | null {
  for (const [id, names] of Object.entries(EXAMPLE_FOLDERS)) if (names[lang] === folder) return id;
  return null;
}
