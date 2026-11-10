import { ATTACHMENT_KINDS, ATTACHMENT_KIND_ORDER, CONNECTION, HTTP_CACHE } from '@plan/config';
import type { HealthResponse, LocaleHintResponse, PublicConfig } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { ping } from '../../db/connection.ts';
import type { AppDeps } from '../context.ts';

/** Health check (containers), public configuration and the language hint (before signing in) */
export function publicRoutes(app: FastifyInstance, deps: AppDeps): void {
  // The lightest answer possible (APP_PING_CONEXION): no session, no database, nothing to cache
  app.get('/api/ping', { config: { public: true } }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return reply.code(204).send();
  });

  // Liveness: the process is serving requests, independent of database/S3 health.
  app.get('/api/live', { config: { public: true } }, async (_req, reply) => reply.code(204).send());

  // Readiness: the API can safely serve a plan when PostgreSQL is reachable.
  // S3 is a recoverable auxiliary dependency and does not remove plan availability.
  app.get('/api/ready', { config: { public: true } }, async (_req, reply) => {
    const ready = await ping(deps.db).catch(() => false);
    return reply.code(ready ? 204 : 503).send();
  });

  // 503 only when the database is down: without the file storage everything but files keeps working
  app.get('/api/health', { config: { public: true } }, async (_req, reply) => {
    const store = deps.attachments.objectStore;
    const [up, stored] = await Promise.all([ping(deps.db), store.kind === 'memory' ? Promise.resolve(true) : store.reachable().catch(() => false)]);
    const body: HealthResponse = { ok: up, version: deps.cfg.version, db: up ? 'up' : 'down', storage: store.kind === 'memory' ? 'memory' : stored ? 'up' : 'down' };
    return reply.code(up ? 200 : 503).send(body);
  });

  app.get('/api/config', { config: { public: true } }, async () => {
    const body: PublicConfig = {
      version: deps.cfg.version,
      ackMinorMs: deps.cfg.ack.minorMs,
      ackMajorMs: deps.cfg.ack.majorMs,
      syncIntervalMs: deps.cfg.syncIntervalMs,
      registration: deps.cfg.registration,
      passwordReset: deps.accounts.canResetPassword,
      quotaBytes: deps.cfg.quota.bytes,
      quotaWarnBytes: deps.cfg.quota.warnBytes,
      attachments: ATTACHMENT_KIND_ORDER.map((k) => {
        const s = ATTACHMENT_KINDS[k];
        return { kind: k, maxPerOwner: s.maxPerOwner, maxBytes: s.maxBytes, extensions: s.extensions, accept: s.accept };
      }),
      yamlMaxBytes: deps.cfg.maxUploadBytes,
      stepsMax: deps.cfg.maxSteps,
      ops: { pollMs: deps.cfg.ops.pollMs, pollWindowMs: deps.cfg.ops.pollWindowMs, flexMs: deps.cfg.ops.flexMs },
      connection: { pingMs: CONNECTION.pingMs, lostAfterMs: CONNECTION.lostAfterMs },
    };
    return body;
  });

  app.get('/api/locale-hint', { config: { public: true } }, async (req, reply) => {
    reply.header('Cache-Control', `private, max-age=${HTTP_CACHE.localeHintMaxAgeS}`);
    const body: LocaleHintResponse = { country: deps.locales.country(req.headers, req.ip) };
    return body;
  });
}
