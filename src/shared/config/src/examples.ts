/**
 * The example plans of examples/ (at the root of the repository), one folder per language: the same
 * plans in Spanish (es), English (en) and Portuguese (pt). An example is identified by its English
 * name; each language names its folder in its own words. The prompt.docx of an example is written in
 * its language's locale (the instructions for the assistant are always in English; only the part
 * meant for the person is translated). «the-reverse-tide» (the owner's original demo, 1,503 steps, a
 * scale test) exists in Spanish only.
 */
export type ExampleLanguage = 'es' | 'en' | 'pt';

export const EXAMPLE_LANGUAGES: readonly ExampleLanguage[] = ['es', 'en', 'pt'];

/** The language whose plans the translations are compared with (every example exists in it) */
export const EXAMPLE_REFERENCE_LANGUAGE: ExampleLanguage = 'es';

/** The locale of the prompt.docx of each language's examples (English with the UK flag) */
export const EXAMPLE_LOCALE: Readonly<Record<ExampleLanguage, string>> = { es: 'es-CL', en: 'en-GB', pt: 'pt-BR' };

/** The folder of every example in each language (absent: not in that language), by its English name */
export const EXAMPLE_FOLDERS: Readonly<Record<string, Readonly<Partial<Record<ExampleLanguage, string>>>>> = {
  'app-launch': { es: 'lanzamiento-app', en: 'app-launch', pt: 'lancamento-app' },
  'delivery-in-parts': { es: 'entrega-en-partes', en: 'delivery-in-parts', pt: 'entrega-em-partes' },
  'demo-juan-pablo': { es: 'demo-juan-pablo', en: 'demo-juan-pablo', pt: 'demo-juan-pablo' },
  'feature-tour': { es: 'recorrido-funciones', en: 'feature-tour', pt: 'tour-de-recursos' },
  'kitchen-renovation': { es: 'remodelacion-cocina', en: 'kitchen-renovation', pt: 'reforma-cozinha' },
  'masters-application': { es: 'postulacion-magister', en: 'masters-application', pt: 'candidatura-mestrado' },
  'moving-boxes': { es: 'cajas-mudanza', en: 'moving-boxes', pt: 'caixas-mudanca' },
  'moving-house': { es: 'mudanza', en: 'moving-house', pt: 'mudanca' },
  'organising-a-conference': { es: 'organizar-conferencia', en: 'organising-a-conference', pt: 'organizar-conferencia' },
  'room-blocking': { es: 'bloqueo-sala', en: 'room-blocking', pt: 'bloqueio-sala' },
  'saving-for-tuition': { es: 'ahorro-matricula', en: 'saving-for-tuition', pt: 'poupanca-matricula' },
  'the-reverse-tide': { es: 'la-marea-inversa' },
  'trip-routes': { es: 'viaje-rutas', en: 'trip-routes', pt: 'viagem-rotas' },
  'update-without-deleting': { es: 'actualizar-sin-borrar', en: 'update-without-deleting', pt: 'atualizar-sem-apagar' },
  'walking-goal': { es: 'meta-caminar', en: 'walking-goal', pt: 'meta-caminhada' },
};

/** The identity of the example in `folder` of `lang` (null: not an example of that language) */
export function exampleIdOf(lang: ExampleLanguage, folder: string): string | null {
  for (const [id, names] of Object.entries(EXAMPLE_FOLDERS)) if (names[lang] === folder) return id;
  return null;
}

/** The folder of the example `id` in `lang` (null: that example does not exist in that language) */
export function exampleFolderOf(id: string, lang: ExampleLanguage): string | null {
  return EXAMPLE_FOLDERS[id]?.[lang] ?? null;
}
