import { ASSISTANT_TEXT_LIMITS, FALLBACK_LOCALE } from '@plan/config';
import { minimalDocument, renderYaml, isoDay } from '@plan/core/file';
import type { Readable } from 'node:stream';
import { assistantTextFits, cleanAssistantRequest } from '@plan/core/policy';
import { buildAssistantDocxStream, STAMP_PATTERN, type AssistantMode } from '../docs/assistant.ts';
import type { UserRow } from './accounts.ts';
import { badRequest, conflict, invalidBody } from './errors.ts';
import { offlineConflict, verifyOfflineWrite } from './offline.ts';
import type { Plans } from './plans.ts';

/** Longest request accepted for the document for assistants (characters) */
export const REQUEST_MAX = ASSISTANT_TEXT_LIMITS.request;
/** Longest request of changes to the structure (C.2 of an edit) */
export const STRUCTURE_MAX = ASSISTANT_TEXT_LIMITS.structure;
const APP_NAME = 'Action Plan';

const emptyDraft: AssistantDraft = { revision: null, request: '', structure: '' };

function draftMode(input: unknown): AssistantMode {
  if (input !== 'create' && input !== 'update') throw invalidBody('mode');
  return input;
}

function draftText(body: Record<string, unknown>, field: 'request' | 'structure', max: number): string {
  const text = body[field] ?? '';
  if (typeof text !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(text)) throw invalidBody(field);
  if (text.length > max && [...text].length > max) throw badRequest('invalid-body', `The ${field} is too long`, { params: { field, max } });
  return text;
}

/**
 * Documents for assistants, built from what the person wrote: «create» (a new plan from scratch)
 * or «update» (changes to the current plan, which goes inside the document), in the language the
 * person works in.
 */
export class Docs {
  constructor(
    private readonly plans: Plans,
    private readonly limits: { maxSteps: number; maxUploadBytes: number },
    private readonly db: Db,
    private readonly secret: string,
  ) {}

  async assistant(user: UserRow, body: Record<string, unknown>, signal?: AbortSignal): Promise<{ data: Readable; fileName: string }> {
    const mode = body['mode'];
    if (mode !== 'create' && mode !== 'update') throw badRequest('invalid-body', 'Invalid request (mode)', { params: { field: 'mode' } });
    const text = (field: string, max: number): string => {
      const raw = typeof body[field] === 'string' ? (body[field] as string) : '';
      // Count the cleaned text, retaining line breaks and significant spaces.
      const clean = cleanAssistantRequest(raw);
      if (!assistantTextFits(clean, max)) throw badRequest('invalid-body', `The ${field} is too long`, { params: { field, max } });
      return clean;
    };
    const request = text('request', REQUEST_MAX);
    // Editing only: the changes to the structure (C.2, optional)
    const structure = mode === 'update' ? draftText(body, 'structure', ASSISTANT_DRAFT.structureChars) : '';
    const stamp = typeof body['stamp'] === 'string' && STAMP_PATTERN.test(body['stamp']) ? body['stamp'] : undefined;
    const locale = user.locale ?? FALLBACK_LOCALE;
    const c = await this.plans.current(user.id);
    const today = isoDay(new Date());
    let yaml: string;
    if (mode === 'update') yaml = await this.plans.yaml(user.id);
    else {
      const doc = minimalDocument(c.doc.plan.title);
      doc.plan.uid = c.doc.plan.uid;
      yaml = renderYaml(doc);
    }
    const data = await buildAssistantDocxStream({ mode: mode as AssistantMode, locale, request, structure, stamp, yaml, today, planTitle: c.doc.plan.title, appName: APP_NAME, maxSteps: this.limits.maxSteps, maxBytes: this.limits.maxUploadBytes }, signal);
    return { data, fileName: `assistant-${mode}-${today}.docx` };
  }
}
