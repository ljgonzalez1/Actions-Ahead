import { EXAMPLE_LOCALE, exampleIdOf, type ExampleLanguage } from '@plan/config';
import { loadPlanText, minimalDocument, renderYaml } from '@plan/core/file';
import { buildAssistantDocx, docCodeFromSeed } from './assistant.ts';
import { concatChunks } from './ooxml.ts';
import { SCENARIOS_BY_LANGUAGE } from './scenarios.ts';

/**
 * The prompt.docx of an example of data/examples/<language> (npm run docs): the document the app would
 * give for the request of its scenario, in the language of its folder (es-CL, en-GB, pt-BR),
 * reproducible (its code, dates and file date come from the example, so regenerating it gives the same
 * bytes and a test can tell when one is stale). A create scenario starts from the template of a new
 * plan (only the uid of the plan is occupied); an update one from the plan of the folder, as the app
 * exports it. `name`: the folder of the example in that language.
 */
export async function buildExamplePrompt(name: string, tasksYaml: string, lang: ExampleLanguage = 'es'): Promise<{ data: Buffer; mode: 'create' | 'update' } | null> {
  const id = exampleIdOf(lang, name);
  const scenario = id ? SCENARIOS_BY_LANGUAGE[lang][id] : undefined;
  if (!scenario) return null;
  const r = loadPlanText(tasksYaml);
  if (!r.document) throw new Error(`${name}/tasks.yaml does not load`);
  const title = r.document.plan.title;
  const today = r.document.plan.start ?? '2026-11-04';
  const update = typeof scenario === 'object';
  const request = update ? scenario.request : scenario;
  const template = minimalDocument(title, new Date(`${today}T12:00`));
  template.plan.uid = r.document.plan.uid;
  const out = await buildAssistantDocx({
    mode: update ? 'update' : 'create',
    locale: EXAMPLE_LOCALE[lang],
    request,
    structure: update ? (scenario.structure ?? '') : '',
    yaml: update ? renderYaml(r.document) : renderYaml(template),
    planUid: r.document.plan.uid,
    revision: update ? 1 : null,
    today,
    stamp: `${today}_09.00`,
    planTitle: title,
    appName: 'Action Plan',
    code: docCodeFromSeed(`${name}\n${request}`),
    createdAt: new Date(`${today}T12:00:00Z`),
  });
  return { data: concatChunks(out), mode: update ? 'update' : 'create' };
}
