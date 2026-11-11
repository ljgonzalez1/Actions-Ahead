import { RATE_LIMITS, UID_PATTERN } from '@plan/config';
import { validateTransitionRequest, type TransitionAuditResponse } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { deadlineFor } from '../../services/ack.ts';
import { invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { RateLimiter } from '../input.ts';

/** Changes that can be asked about (X-Op-Id) */
const OP = { config: { op: true } } as const;

/**
 * Forced states and timer actions (AP2_FORZAR_ESTADO, AP2_TIMERS_FORZAR): preview, commit (re-checked
 * against the current revision inside the write) and the audit of a step.
 */
export function transitionRoutes(app: FastifyInstance, deps: AppDeps): void {
  const edits = new RateLimiter(RATE_LIMITS.editOps.windowMs, RATE_LIMITS.editOps.max);

  app.post('/api/state/transition/preview', async (req) => {
    const me = userOf(req);
    edits.take(String(me.id));
    const v = validateTransitionRequest(req.body, false);
    if (!v.ok) throw invalidBody(v.field);
    return deps.transitions.preview(me.id, v.value);
  });

  app.post('/api/state/transition', OP, async (req) => {
    const me = userOf(req);
    edits.take(String(me.id));
    const v = validateTransitionRequest(req.body, true);
    if (!v.ok) throw invalidBody(v.field);
    return deps.transitions.commit(me, v.value, deadlineFor(req, deps.cfg, 'minor'), req.ip);
  });

  app.get<{ Params: { uid: string } }>('/api/state/:uid/audit', async (req) => {
    if (!UID_PATTERN.test(req.params.uid)) throw invalidBody('uid');
    return { entries: await deps.transitions.history(deps.db.kysely, userOf(req).id, req.params.uid) } satisfies TransitionAuditResponse;
  });
}
