import type { ExampleLanguage } from '@plan/config';
import { SCENARIOS_EN } from './scenarios.en.ts';
import { SCENARIOS_ES } from './scenarios.es.ts';
import { SCENARIOS_PT } from './scenarios.pt.ts';

/**
 * Example requests (Part C of the prompt.docx of examples/<language>/). Every text is what a person
 * would write; the tasks.yaml next to it is what an assistant should answer. scenarios.es.ts,
 * scenarios.en.ts and scenarios.pt.ts have the same requests in Spanish, English and Portuguese, keyed
 * by the English name of the example (as EXAMPLE_FOLDERS). A plain text is a document of mode
 * «create»; an object of mode «update» is an edit of the tasks.yaml of its folder (its answer is the
 * update.yaml next to it). Where a request is vague, the tasks.yaml says so with an assumption or a
 * missing-data comment.
 */
export type Scenario = string | { mode: 'update'; request: string; structure?: string };

/** The requests of every language, by example (its English name) */
export const SCENARIOS_BY_LANGUAGE: Readonly<Record<ExampleLanguage, Record<string, Scenario>>> = { es: SCENARIOS_ES, en: SCENARIOS_EN, pt: SCENARIOS_PT };
