import { ASSISTANT_FLOW, DOCX_GENERATION, FALLBACK_LOCALE, LOCALES, type LocaleCode } from '@plan/config';
import { minimalDocument, renderYaml, isoDay } from '@plan/core/file';
import { cleanNotes } from '@plan/core/policy';
import { buildAssistantDocx, STAMP_PATTERN, type AssistantMode } from '../docs/assistant.ts';
import { DocxAborted } from '../docs/ooxml.ts';
import type { UserRow } from './accounts.ts';
import { AppError, badRequest } from './errors.ts';
import type { Plans } from './plans.ts';

/** Longest request accepted for the document for assistants (characters, the same as the app's box) */
export const REQUEST_MAX = ASSISTANT_FLOW.requestMax;
/** Longest request of changes to the structure (C.2 of an edit) */
export const STRUCTURE_MAX = ASSISTANT_FLOW.structureMax;
const APP_NAME = 'Action Plan';

export interface AssistantDoc {
  /** The .docx in compressed chunks, in order (sent as they are: never one more copy of the whole file) */
  chunks: Uint8Array[];
  sizeBytes: number;
  fileName: string;
}

/** The generation went past its time limit: a recoverable error, nothing changed (503, try again) */
export const docsTimeout = (timeoutMs: number) => new AppError(503, 'docs-timeout', 'Building the Word document took too long and it was stopped. Nothing changed: try again in a moment.', { params: { timeoutMs }, retryAfterS: 5 });

/**
 * Documents for assistants, built from what the person wrote: «create» (a new plan from scratch) or
 * «update» (changes to the current plan, which goes inside the document complete, with its identifiers).
 * ONE .docx per operation whatever the size of the plan, written as a stream: the YAML of the plan is
 * rendered one line at a time and the document is kept only compressed. The generation is bounded by
 * DOCX_GENERATION.timeoutMs (the owner's item «Extend the time limit for generating the Word document»: 2.5 × the
 * timeout adjusted by 1.3): past it, it is aborted and answered with the recoverable error docs-timeout.
 */
export class Docs {
  constructor(
    private readonly plans: Plans,
    private readonly limits: { maxSteps: number; maxUploadBytes: number; timeoutMs?: number },
  ) {}

  async assistant(user: UserRow, body: Record<string, unknown>, signal?: AbortSignal): Promise<AssistantDoc> {
    const mode = body['mode'];
    if (mode !== 'create' && mode !== 'update') throw badRequest('invalid-body', 'Invalid request (mode)', { params: { field: 'mode' } });
    const text = (field: string, max: number): string => {
      const raw = typeof body[field] === 'string' ? (body[field] as string) : '';
      // Line breaks are kept; control and invisible characters are removed (one more character than allowed is kept, to tell it is too long)
      const clean = cleanNotes(raw, max + 1);
      if ([...clean].length > max) throw badRequest('invalid-body', `The ${field} is too long`, { params: { field, max } });
      return clean;
    };
    const request = text('request', REQUEST_MAX);
    // Editing only: the changes to the structure (C.2, optional)
    const structure = mode === 'update' ? text('structure', STRUCTURE_MAX) : '';
    const stamp = typeof body['stamp'] === 'string' && STAMP_PATTERN.test(body['stamp']) ? body['stamp'] : undefined;
    // The contract allows the active locale of the interface in the body (a known code only); else the account's
    const asked = typeof body['locale'] === 'string' ? LOCALES.find((l) => l.code === body['locale'])?.code : undefined;
    const locale: LocaleCode | string = asked ?? user.locale ?? FALLBACK_LOCALE;
    const timeoutMs = this.limits.timeoutMs ?? DOCX_GENERATION.timeoutMs;
    const deadline = AbortSignal.timeout(timeoutMs);
    const abort = signal ? AbortSignal.any([deadline, signal]) : deadline;
    const today = isoDay(new Date());
    const c = await this.plans.current(user.id);
    let source: { rev: number | null; planUid: string; yaml: string | Iterable<string> };
    if (mode === 'update') {
      const y = await this.plans.yamlChunks(user.id);
      source = { rev: y.rev, planUid: y.planUid, yaml: y.chunks };
    } else {
      const doc = minimalDocument(c.doc.plan.title);
      doc.plan.uid = c.doc.plan.uid;
      source = { rev: null, planUid: doc.plan.uid, yaml: renderYaml(doc) };
    }
    try {
      const out = await buildAssistantDocx(
        {
          mode: mode as AssistantMode,
          locale,
          request,
          structure,
          stamp,
          yaml: source.yaml,
          planUid: source.planUid,
          revision: source.rev,
          today,
          planTitle: c.doc.plan.title,
          appName: APP_NAME,
          maxSteps: this.limits.maxSteps,
          maxBytes: this.limits.maxUploadBytes,
        },
        { signal: abort },
      );
      return { chunks: out.chunks, sizeBytes: out.sizeBytes, fileName: `assistant-${mode}-${today}.docx` };
    } catch (e) {
      if (e instanceof DocxAborted && deadline.aborted) throw docsTimeout(timeoutMs);
      throw e;
    }
  }
}
