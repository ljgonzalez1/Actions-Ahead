import { ATTACHMENT_KINDS, ATTACHMENT_KIND_ORDER, CONNECTION, HTTP_CACHE } from '@plan/config';
import type { ApiInstanceResponse, HealthResponse, LocaleHintResponse, PublicConfig } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { ping } from '../../db/connection.ts';
import { NONCE_PATTERN } from '../../services/apiIdentity.ts';
import type { AppDeps } from '../context.ts';

/** Health check (containers), public configuration and the language hint (before signing in) */
export function publicRoutes(app: FastifyInstance, deps: AppDeps): void {
  // The lightest answer possible (REQ_PING_CONNECTION): no session, no database, nothing to cache
  app.get('/api/ping', { config: { public: true } }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return reply.code(204).send();
  });

  /*
   * REQ_API_CHAIN: who this API is, for the app that tries the addresses of PUBLIC_API_URL in order
   * and for the site server (which writes the identity and the addresses in the page). With a
   * challenge and an account, the proof made with the key that account's app received with its session.
   */
  app.get<{ Querystring: { nonce?: string; user?: string } }>('/api/instance', { config: { public: true } }, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const body: ApiInstanceResponse = { instance: await deps.identity.instance(), version: deps.cfg.version, path: deps.cfg.apiBasePath, addresses: deps.network.current().apiAddresses };
    const nonce = typeof req.query.nonce === 'string' && NONCE_PATTERN.test(req.query.nonce) ? req.query.nonce : null;
    const user = typeof req.query.user === 'string' && /^\d{1,15}$/.test(req.query.user) ? Number(req.query.user) : 0;
    if (nonce && user > 0) body.proof = await deps.identity.proof(user, nonce);
    return body;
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
      // REGISTRATION_ENABLED and a working mail server: the applicant and the administrator are written to
      registration: await deps.accounts.registrationOpen(true),
      // Only while e-mail is enabled and its settings verified (REQ_RECOVER_PASSWORD)
      passwordReset: await deps.recovery.available(true),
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
      share: deps.cfg.share,
    };
    return body;
  });

  app.get('/api/locale-hint', { config: { public: true } }, async (req, reply) => {
    reply.header('Cache-Control', `private, max-age=${HTTP_CACHE.localeHintMaxAgeS}`);
    const body: LocaleHintResponse = { country: deps.locales.country(req.headers, req.ip) };
    return body;
  });
}
