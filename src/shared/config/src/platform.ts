import { ASSISTANT_FLOW } from './flows.ts';
import { DAY_MS, MINUTE_MS, SECOND_MS } from './units.ts';

/**
 * Tunables of the API platform (server area): timer and reminder jobs, staged proposals of
 * uploads, search, drafts of the assistant document and idempotency.
 */
export const PLATFORM = {
  timers: {
    /** Every replica looks for due timer jobs this often (REQ_TIMERS_AUTO) */
    sweepMs: 15 * SECOND_MS,
    /** Jobs applied per sweep (each in its own transaction) */
    batch: 50,
    /** Timers due within this horizon get their job (later ones are scheduled by a later write or rescan) */
    horizonMs: 400 * DAY_MS,
    /** Goal periods that ended this long ago and were never closed are still closed (REQ_MATH_EXPIRY) */
    goalLookbackMs: 35 * DAY_MS,
    /** Finished jobs are kept as history this long */
    keepMs: 30 * DAY_MS,
    /** A timer held back by a block whose end is not known (an event in progress) is checked again this often (REQ_BLOCKING_EVAL) */
    heldRetryMs: 5 * MINUTE_MS,
  },
  reminders: {
    /** Every replica looks for due reminders this often (REQ_RECURRENCE_NOTIFY) */
    sweepMs: 30 * SECOND_MS,
    batch: 50,
    /** Occurrences this far ahead get their reminder job */
    horizonMs: 14 * DAY_MS,
    /** A reminder later than this after its time is not sent any more (the server was down) */
    staleMs: 30 * MINUTE_MS,
    /** Transient failures of the push service are tried again this many times */
    maxAttempts: 5,
    /** First wait before retrying (doubles each time, with jitter) */
    retryMinMs: 30 * SECOND_MS,
    retryMaxMs: 30 * MINUTE_MS,
    /** A claimed reminder that was not finished is free again after this */
    leaseMs: 2 * MINUTE_MS,
    /** Minutes before the start of an occurrence when it is announced (the default rule) */
    defaultLeadMinutes: 0,
  },
  proposals: {
    /** A previewed upload or assistant proposal can be applied this long (REQ_DOCX_VALIDATE_CHANGES) */
    ttlMs: 30 * MINUTE_MS,
    /** Items of the canonical manifest returned with a preview (the full list stays on the server) */
    manifestPreviewMax: 20_000,
  },
  search: {
    /** Results per page (REQ_SEARCH_INDEX) */
    pageSize: 50,
    /** Characters of a query (and of a tag filter) */
    queryMax: 200,
    /** Characters of the matched text returned with a result */
    snippetMax: 160,
  },
  drafts: {
    /** Characters of the text of a draft of the assistant document (REQ_DOC_DRAFTS): the whole request */
    textMax: ASSISTANT_FLOW.requestMax,
  },
} as const;
