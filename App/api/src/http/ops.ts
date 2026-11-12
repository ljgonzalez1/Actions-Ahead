import { OPS, RATE_LIMITS } from '@plan/config';
import type { OpInfo, OpResponse } from '@plan/core';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from 'fastify';
import { sha256 } from '../db/util.ts';
import { invalidBody } from '../services/errors.ts';
import { opAbandoned, opScope, opUnknown } from '../services/ops.ts';
import { errorAnswer } from './answer.ts';
import { userOf, type AppDeps } from './context.ts';
import { RateLimiter } from './input.ts';

/**
 * Routes of changes that can be asked about (APP_TIMEOUT_BACKEND). A route marked
 * `{ config: { op: true } }` that receives «X-Op-Id»:
 *  · runs once per identifier: a retry gets the answer kept (or «in progress», 202);
 *  · answers «in progress» (202 { op }) when it is still running after OPS_EARLY_REPLY_MS (8 s,
 *    before a proxy of 10 s cuts the request) and carries on; its answer is kept for the app,
 *    which asks for it (GET /api/ops/:id) once a second;
 *  · gets OPS_FLEX_MS more before its deadline (deadlineFor);
 * Without «X-Op-Id» it works as before (tools and older apps). Its handler returns its answer.
 */

/** «in progress», or what is known of a change that has no answer to replay */
const pending = (op: OpInfo): OpResponse => ({ op: { ...op, result: null } });

function replay(reply: FastifyReply, op: OpInfo): FastifyReply {
  reply.header('X-Op-Replay', '1');
  if (op.status === 'abandoned') throw opAbandoned();
  if ((op.status === 'done' || op.status === 'failed') && op.result !== null && op.httpStatus) return reply.code(op.httpStatus).send(op.result);
  return reply.code(202).send(pending(op));
}

type Outcome = { ok: true; value: unknown } | { ok: false; err: unknown };

export function installOps(app: FastifyInstance, deps: AppDeps): void {
  app.decorateRequest('opId', null);
  app.addHook('onRoute', (route) => {
    if (!route.config?.op) return;
    const handler = route.handler as RouteHandlerMethod;
    const name = `${Array.isArray(route.method) ? route.method.join(',') : String(route.method)} ${route.url}`;
    route.handler = async function opHandler(this: FastifyInstance, req: FastifyRequest, reply: FastifyReply): Promise<unknown> {
      const id = req.headers['x-op-id'];
      if (id === undefined) return handler.call(this, req, reply);
      if (typeof id !== 'string' || !OPS.idPattern.test(id)) throw invalidBody('x-op-id');
      const me = userOf(req);
      const bodyHash = sha256(Buffer.isBuffer(req.body) ? req.body : JSON.stringify(req.body ?? null));
      const requestHash = sha256(JSON.stringify([req.method, req.url, req.headers['x-file-name'], req.headers['content-type'], bodyHash]));
      const known = await deps.ops.begin(me.id, id, name, requestHash);
      if (known) return replay(reply, known);
      req.opId = id;
      const work = opScope.run({ userId: me.id, opId: id }, () => Promise.resolve().then(() => handler.call(this, req, reply)));
      // The answer is kept before it is sent: once the app has it, asking about the change gives it too
      const kept: Promise<Outcome> = work.then(
        (value: unknown) => ({ ok: true as const, value }),
        (err: unknown) => ({ ok: false as const, err }),
      ).then(async (o) => {
        try {
          if (o.ok) await deps.ops.finish(me.id, id, 200, o.value ?? null, false);
          else {
            const a = errorAnswer(o.err, req);
            await deps.ops.finish(me.id, id, a.status, a.body, true);
          }
        } catch (e) {
          req.log.warn(`The answer of the change ${id} was not kept: ${e instanceof Error ? e.message : String(e)}`);
        }
        return o;
      });
      let timer: NodeJS.Timeout | undefined;
      const early = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), deps.cfg.ops.earlyReplyMs);
      });
      const first = await Promise.race([kept, early]);
      clearTimeout(timer);
      if (first === null) {
        req.log.info(`The change ${id} (${name}) is still running: answered «in progress»`);
        return reply.code(202).send({ op: { id, status: 'running', httpStatus: null, result: null } } satisfies OpResponse);
      }
      if (first.ok) return first.value;
      throw first.err;
    };
  });
}

/** What the app asks while it waits: the state of a change, and giving it up */
export function opRoutes(app: FastifyInstance, deps: AppDeps): void {
  const checks = new RateLimiter(RATE_LIMITS.opChecks.windowMs, RATE_LIMITS.opChecks.max);
  const opId = (v: string): string => {
    if (!OPS.idPattern.test(v)) throw invalidBody('id');
    return v;
  };

  app.get<{ Params: { id: string } }>('/api/ops/:id', { config: { roles: 'any' } }, async (req) => {
    const me = userOf(req);
    checks.take(String(me.id));
    const op = await deps.ops.get(me.id, opId(req.params.id));
    if (!op) throw opUnknown();
    return { op } satisfies OpResponse;
  });

  /** The app's window ended: the change is never applied after this (unless it already was) */
  app.post<{ Params: { id: string } }>('/api/ops/:id/abandon', { config: { roles: 'any' } }, async (req) => {
    const me = userOf(req);
    checks.take(String(me.id));
    return { op: await deps.ops.abandon(me.id, opId(req.params.id)) } satisfies OpResponse;
  });
}
