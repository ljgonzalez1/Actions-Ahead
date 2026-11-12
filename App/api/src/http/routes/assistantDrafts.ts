import type { AssistantDraftResponse } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody } from '../input.ts';

/** Save explicit AI request drafts without changing or exporting the plan. */
export function assistantDraftRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.get('/api/docs/draft', async (req) => {
    const query = req.query;
    const params = query !== null && typeof query === 'object' && !Array.isArray(query) ? query as Record<string, unknown> : {};
    return { draft: await deps.assistantDrafts.read(userOf(req).id, params) } satisfies AssistantDraftResponse;
  });
  app.post('/api/docs/draft', { config: { op: true } }, async (req) => ({ draft: await deps.assistantDrafts.save(userOf(req).id, objectBody(req.body)) }) satisfies AssistantDraftResponse);
}
