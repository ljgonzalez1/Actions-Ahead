import cookie from '@fastify/cookie';
import { IMAGE, KIB, SERVER } from '@plan/config';
import type { ApiErrorBody } from '@plan/core';
import Fastify, { LogController, type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { isHostAllowed } from '../config/hosts.ts';
import { sameSecret } from '../db/util.ts';
import { AppError, forbidden, unauthorized } from '../services/errors.ts';
import type { AppDeps } from './context.ts';
import { accountRoutes } from './routes/account.ts';
import { adminRoutes } from './routes/admin.ts';
import { attachmentRoutes } from './routes/attachments.ts';
import { authRoutes } from './routes/auth.ts';
import { planRoutes } from './routes/plan.ts';
import { publicRoutes } from './routes/public.ts';
import { noteRoutes } from './routes/notes.ts';
import { assistantDraftRoutes } from './routes/assistantDrafts.ts';
import { shareRoutes } from './routes/shares.ts';
import { errorAnswer } from './answer.ts';
import { installOps, opRoutes } from './ops.ts';

/**
 * HTTP server (Fastify): the API under /api, behind the gateway (nginx), which balances the
 * requests among the API instances. The site is served by the web containers.
 *
 *  · Requests must come through the gateway: it adds a secret header (x-gateway-key) that the API
 *    checks (the health check excepted, used by Docker inside the container).
 *  · Only the hosts of ALLOWED_HOSTS are answered.
 *  · CORS: CORS_ORIGINS (default «*»: public bearer requests only, never wildcard cookies). The session travels
 *    in a SameSite=Lax cookie (browsers) or as «Authorization: Bearer» (apps).
 *  · Everything needs a session except the routes marked public. User routes refuse the
 *    administrator (who has no plan) and admin routes refuse users.
 *  · Errors answer { error: { code, params?, message, detail?, llm?, issues? } }.
 */

const ORIGIN_MAX = 300;
const CORS_MAX_AGE_S = 600;
const BEARER = 'Bearer ';
const HEALTH = '/api/health';
/** Room on top of the largest original photo (multipart framing is not used: raw bodies) */
const UPLOAD_SLACK = 64 * KIB;

export function applyCors(req: FastifyRequest, reply: FastifyReply, allowed: '*' | string[]): void {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length < ORIGIN_MAX) {
    if (allowed === '*') {
      // A wildcard is intentionally public for bearer-token clients, never
      // credentialed: reflecting arbitrary origins with cookies is unsafe.
      reply.header('Access-Control-Allow-Origin', '*');
      reply.header('Vary', 'Origin');
      reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-Ack-Timeout, X-File-Name, X-Op-Id');
      reply.header('Access-Control-Max-Age', String(CORS_MAX_AGE_S));
      return;
    }
    if (!allowed.includes(origin.replace(/\/+$/, ''))) return;
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Vary', 'Origin');
    reply.header('Access-Control-Allow-Credentials', 'true');
  } else if (allowed === '*') reply.header('Access-Control-Allow-Origin', '*');
  reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-Ack-Timeout, X-File-Name, X-Op-Id');
  reply.header('Access-Control-Expose-Headers', 'Content-Disposition, Retry-After, X-Op-Replay');
  reply.header('Access-Control-Max-Age', String(CORS_MAX_AGE_S));
}

/** The request came over HTTPS (directly or through the gateway): only then is the cookie «Secure» */
export const isHttps = (req: FastifyRequest): boolean => req.protocol === 'https';

/** Cookie-based cross-origin writes require an explicit, HTTPS origin allowlist. */
export function cookieOriginAllowed(origin: string | undefined, host: string | undefined, allowed: '*' | string[], splitMode: boolean): boolean {
  if (!origin) return !splitMode;
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) return false;
    // The origin of the API is always allowed for same-origin browser writes.
    if (parsed.host === host) return true;
    return allowed !== '*' && allowed.includes(origin) && (!splitMode || parsed.protocol === 'https:');
  } catch {
    return false;
  }
}

export function sessionToken(req: FastifyRequest, cookieName: string): string | null {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith(BEARER)) return header.slice(BEARER.length).trim();
  return req.cookies[cookieName] ?? null;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: { level: deps.cfg.logLevel },
    trustProxy: deps.cfg.trustProxy,
    // Every JSON body; the uploads of plans (and of files) declare their own, larger limit
    bodyLimit: SERVER.jsonBodyLimitBytes,
    requestTimeout: 390_000,
    logController: new LogController({ disableRequestLogging: deps.cfg.logLevel !== 'debug' && deps.cfg.logLevel !== 'trace' }),
    routerOptions: { maxParamLength: SERVER.maxParamLength },
  });

  app.decorateRequest('user', null);
  void app.register(cookie);

  app.addHook('onRequest', async (req, reply) => {
    applyCors(req, reply, deps.cfg.corsOrigins);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cache-Control', 'no-store');
    if (req.url === HEALTH || req.url === '/api/live' || req.url === '/api/ready') return;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.cookies[deps.accounts.cookieName] && !req.headers.authorization &&
        !cookieOriginAllowed(req.headers.origin, req.headers.host, deps.cfg.corsOrigins, deps.cfg.crossOriginCookies)) {
      return reply.code(403).send({ error: { code: 'origin-not-allowed', message: 'This origin cannot perform authenticated changes' } } satisfies ApiErrorBody);
    }
    // Only through the gateway
    if (deps.gatewayKey) {
      const given = req.headers[SERVER.gatewayHeader];
      if (typeof given !== 'string' || !sameSecret(given, deps.gatewayKey)) {
        const body: ApiErrorBody = { error: { code: 'gateway', message: 'Requests must come through the gateway' } };
        return reply.code(403).send(body);
      }
    }
    if (!isHostAllowed(deps.cfg.allowedHosts, req.headers.host)) {
      const body: ApiErrorBody = { error: { code: 'host-not-allowed', message: 'This address is not allowed', params: { host: String(req.headers.host ?? '').slice(0, ORIGIN_MAX) } } };
      return reply.code(421).send(body);
    }
  });
  app.options('/*', { config: { public: true } }, async (_req, reply) => reply.code(204).send());

  // Session and role
  app.addHook('preHandler', async (req) => {
    const config = req.routeOptions.config;
    // Unknown addresses answer 404 (without asking for a session first)
    if (req.routeOptions.url === undefined) return;
    const token = sessionToken(req, deps.accounts.cookieName);
    if (config.public) {
      // Public routes still know who is signed in (for the statistics)
      if (token) req.user = await deps.accounts.verify(token);
      return;
    }
    const user = await deps.accounts.verify(token);
    if (!user) throw unauthorized();
    const allowed = config.roles ?? 'user';
    if (allowed !== 'any' && user.role !== allowed) throw forbidden();
    req.user = user;
  });

  app.addHook('onResponse', async (req) => {
    if (req.url !== HEALTH && req.url !== '/api/live' && req.url !== '/api/ready') deps.ipStats.hit(req.ip, req.user?.id ?? null);
  });

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) {
      if (err.status === 401) reply.clearCookie(deps.accounts.cookieName, { path: '/' });
      if (err.extra.retryAfterS) reply.header('Retry-After', String(err.extra.retryAfterS));
    }
    const a = errorAnswer(err, req);
    return reply.code(a.status).send(a.body);
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'not-found', message: 'That API address does not exist' } } satisfies ApiErrorBody));

  // Routes of changes ({ config: { op: true } }) can be asked about (X-Op-Id): before the routes
  installOps(app, deps);

  void app.register(async (api) => {
    publicRoutes(api, deps);
    opRoutes(api, deps);
    authRoutes(api, deps);
    accountRoutes(api, deps);
    planRoutes(api, deps);
    shareRoutes(api, deps);
    noteRoutes(api, deps);
    assistantDraftRoutes(api, deps);
    adminRoutes(api, deps);
  });
  // Raw file uploads get their own content parsers (encapsulated in this plugin)
  void app.register(async (files) => attachmentRoutes(files, deps, IMAGE.maxInputBytes + UPLOAD_SLACK));

  return app;
}
