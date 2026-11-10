import { ATTACHMENT_KINDS, ATTACHMENT_KIND_ORDER, CONNECTION, HTTP_CACHE } from '@plan/config';
import type { HealthResponse, LocaleHintResponse, PublicConfig } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { backupMaintenance } from '../../services/backup/references.ts';
import type { AppDeps } from '../context.ts';

/** Health check (containers), public configuration and the language hint (before signing in) */
export function publicRoutes(app: FastifyInstance, deps: AppDeps): void {
  // The lightest answer possible (APP_PING_CONEXION): no session, no database, nothing to cache
  app.get('/api/ping', { config: { public: true } }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return reply.code(204).send();
  });

  app.get('/api/livez', { config: { public: true } }, async (_req, reply) => reply.code(204).send());

  // Readiness checks PostgreSQL. Without the file storage only file operations are unavailable.
  app.get('/api/health', { config: { public: true } }, async (_req, reply) => {
    const store = deps.attachments.objectStore;
    const [maintenance, stored] = await Promise.all([backupMaintenance(deps.db.kysely).catch(() => null), store.kind === 'memory' ? Promise.resolve(true) : store.reachable().catch(() => false)]);
    const body: HealthResponse = { ok: maintenance === false, version: deps.cfg.version, db: maintenance === null ? 'down' : 'up', storage: store.kind === 'memory' ? 'memory' : stored ? 'up' : 'down' };
    return reply.code(body.ok ? 200 : 503).send(body);
  });

  app.get('/api/config', { config: { public: true } }, async () => {
    const body: PublicConfig = {
      version: deps.cfg.version,
      ackMinorMs: deps.cfg.ack.minorMs,
      ackMajorMs: deps.cfg.ack.majorMs,
      syncIntervalMs: deps.cfg.syncIntervalMs,
      registration: deps.cfg.registration,
      passwordReset: await deps.accounts.canResetPassword(),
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
