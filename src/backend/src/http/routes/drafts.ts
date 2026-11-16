import { PLATFORM, RATE_LIMITS, SERVER } from '@plan/config';
import type { DraftResponse } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { isDraftFlow, type DraftFlow } from '../../services/drafts.ts';
import { invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody, RateLimiter } from '../input.ts';

/** Changes that can be asked about (X-Op-Id); a whole draft fits in the body (its length is checked by the service) */
const OP = { config: { op: true }, bodyLimit: PLATFORM.drafts.textMax * SERVER.jsonBytesPerChar + SERVER.jsonBodyLimitBytes } as const;

/** Drafts of the assistant document (REQ_DOC_DRAFTS): read when the flow opens, saved while typing */
export function draftRoutes(app: FastifyInstance, deps: AppDeps): void {
  const saves = new RateLimiter(RATE_LIMITS.editOps.windowMs, RATE_LIMITS.editOps.max);
  const flowOf = (v: string): DraftFlow => {
    if (!isDraftFlow(v)) throw invalidBody('flow');
    return v;
  };

  app.get<{ Params: { flow: string } }>('/api/drafts/:flow', async (req) => ({ draft: await deps.drafts.get(userOf(req).id, flowOf(req.params.flow)) }) satisfies DraftResponse);

  app.put<{ Params: { flow: string } }>('/api/drafts/:flow', OP, async (req) => {
    const me = userOf(req);
    saves.take(String(me.id));
    return { draft: await deps.drafts.save(me.id, flowOf(req.params.flow), objectBody(req.body), me.uid) } satisfies DraftResponse;
  });
}
