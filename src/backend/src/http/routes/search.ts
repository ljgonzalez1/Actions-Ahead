import { RATE_LIMITS } from '@plan/config';
import type { SearchResponse } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { userOf, type AppDeps } from '../context.ts';
import { RateLimiter } from '../input.ts';

/** Search of the steps of the plan (AP2_BUSCADOR_INDICE): text and filters, accent- and case-insensitive, paged */
export function searchRoutes(app: FastifyInstance, deps: AppDeps): void {
  const queries = new RateLimiter(RATE_LIMITS.syncChecks.windowMs, RATE_LIMITS.syncChecks.max);
  app.get<{ Querystring: { q?: string; line?: string; tab?: string; tag?: string; cursor?: string } }>('/api/search', async (req) => {
    const me = userOf(req);
    queries.take(String(me.id));
    return (await deps.search.query(me.id, req.query)) satisfies SearchResponse;
  });
}
