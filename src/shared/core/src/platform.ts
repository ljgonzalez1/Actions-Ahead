/**
 * Error codes of the API platform (server area): identities, atomic rules, forced transitions,
 * uploads and proposals, idempotency, drafts. Spread into API_ERROR_CODES; their sentences live in
 * `messages/areas/server.ts` (`serverErrors`), spread into every locale's `errors`.
 */
export const PLATFORM_ERROR_CODES = [
  /** Two elements of the plan would share an identity (the database refused it): nothing was saved */
  'uid-duplicate',
  /** Another member of the exclusive (XOR) group is in progress (params.group, params.occupant) */
  'exclusive-occupied',
  /** A reservation does not fit in the free money (params.free, minor units) */
  'money-insufficient',
  /** A file or the combined plan has more nodes than allowed (params.scope: file | plan, params.max, params.file?) */
  'plan-limit',
  /** The draft was saved elsewhere with a newer revision (params.revision; the answer carries both texts) */
  'draft-conflict',
  /** The plan was replaced after this draft of a change was written: it is not filed under the new plan */
  'draft-plan-changed',
  /** The draft was written by another account than the one signed in now: it is never filed under this one */
  'draft-account-changed',
  /** The situation changed between the preview of a forced state and its confirmation: review it again */
  'transition-reconfirm',
  /** The state cannot be forced: resolve its origin first (requirements, route, line, exclusive group) */
  'transition-forbidden',
  /** That state does not exist for this kind of step */
  'transition-not-allowed',
  /** The upload deletes elements and the deletion was not confirmed explicitly (params.count) */
  'delete-unconfirmed',
  /** The approved proposal changed (bytes, plan, revision or scope): preview it again */
  'proposal-changed',
  /** The proposal touches something outside what can be approved (params.field) */
  'proposal-scope',
  /** The same X-Op-Id was used for a different request (another body) */
  'op-mismatch',
  /** If-Match does not match the current revision (params.rev: current, params.base: given) */
  'precondition-failed',
] as const;

export type PlatformErrorCode = (typeof PLATFORM_ERROR_CODES)[number];
