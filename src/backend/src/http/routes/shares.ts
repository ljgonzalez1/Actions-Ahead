import { RATE_LIMITS } from '@plan/config';
import type { ShareHeadResponse, SharesResponse, ShareViewResponse } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { RateLimiter } from '../input.ts';

const OP = { config: { op: true } } as const;
const ID = /^\d{1,12}$/;

/**
 * Shared links. The owner lists (every link: active, expired and revoked, newest first, with its
 * status and its /shr/ URL), creates and revokes them; revoked links stay in the history. Anyone with a
 * link sees, read only, the tabs it shows (no session: the token is the key; every request checks it).
 */
export function shareRoutes(app: FastifyInstance, deps: AppDeps): void {
  const views = new RateLimiter(RATE_LIMITS.shareViews.windowMs, RATE_LIMITS.shareViews.max);
  const creations = new RateLimiter(RATE_LIMITS.shareCreations.windowMs, RATE_LIMITS.shareCreations.max);
  const idOf = (v: string): number => {
    if (!ID.test(v)) throw invalidBody('id');
    return Number(v);
  };

  app.get('/api/shares', async (req) => ({ shares: await deps.shares.list(userOf(req).id) }) satisfies SharesResponse);

  app.post('/api/shares', OP, async (req) => {
    const me = userOf(req);
    creations.take(String(me.id));
    return { share: await deps.shares.create(me, req.body, req.ip) };
  });

  app.post<{ Params: { id: string } }>('/api/shares/:id/revoke', OP, async (req) => ({ share: await deps.shares.revoke(userOf(req), idOf(req.params.id), req.ip) }));

  // v8: a link is never deleted from the history (v7's DELETE /api/shares/:id is retired): revoke it instead

  // The viewer (no session; read only, also on the server: there is no route that changes anything)
  app.get<{ Params: { token: string } }>('/api/share/:token', { config: { public: true } }, async (req) => {
    views.take(req.ip);
    return (await deps.shares.view(req.params.token)) satisfies ShareViewResponse;
  });

  app.get<{ Params: { token: string } }>('/api/share/:token/head', { config: { public: true } }, async (req) => {
    views.take(req.ip);
    return (await deps.shares.head(req.params.token)) satisfies ShareHeadResponse;
  });
}
