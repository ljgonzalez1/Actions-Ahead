import cookie from '@fastify/cookie';
import { IMAGE, KIB, SERVER } from '@plan/config';
import type { ApiErrorBody } from '@plan/core';
import Fastify, { LogController, type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { isHostAllowed } from '../config/hosts.ts';
import { sameSecret } from '../db/util.ts';
import { backupMaintenance } from '../services/backup/references.ts';
import { AppError, forbidden, unavailable, unauthorized } from '../services/errors.ts';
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
 *  · CORS: CORS_ORIGINS (default «*»: any origin, without cross-origin credentials). The session travels
 *    in a SameSite=Lax cookie (browsers) or as «Authorization: Bearer» (apps).
 *  · Everything needs a session except the routes marked public. User routes refuse the
 *    administrator (who has no plan) and admin routes refuse users.
 *  · Errors answer { error: { code, params?, message, detail?, llm?, issues? } }.
 */

const ORIGIN_MAX = 300;
const CORS_MAX_AGE_S = 600;
const BEARER = 'Bearer ';
const HEALTH = '/api/health';
const LIVE = '/api/livez';
/** Room on top of the largest original photo (multipart framing is not used: raw bodies) */
const UPLOAD_SLACK = 64 * KIB;

/** A browser cookie may modify data only from this origin or an explicitly trusted one. */
export function cookieOriginAllowed(
  origin: string | undefined, protocol: string, host: string | undefined,
  allowed: '*' | string[], publicUrl: string | null = null,
): boolean {
  // A missing Origin is allowed for non-browser clients. Never trust an opaque or malformed
  // Origin, even when the reverse proxy provides incorrect scheme/host information.
  if (origin === undefined) return true;
  if (origin.length === 0 || origin.length > ORIGIN_MAX) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) return false;
    if (allowed !== '*' && allowed.includes(origin)) return true;
    // PUBLIC_URL is the configured external browser origin, unlike req.protocol which may
    // describe the internal HTTP hop when TLS was terminated by an upstream reverse proxy.
    // It must be explicitly configured; CORS_ORIGINS=* never grants cookie writes.
    if (publicUrl && new URL(publicUrl).origin === origin) return true;
    return !!host && new URL(`${protocol}://${host}`).origin === origin;
  } catch {
    return false;
  }
}

export function applyCors(req: FastifyRequest, reply: FastifyReply, allowed: '*' | string[], trustedOrigin: boolean): void {
  const origin = req.headers.origin;
  if (allowed === '*') {
    // A literal wildcard must never be combined with Access-Control-Allow-Credentials.
    reply.header('Access-Control-Allow-Origin', '*');
  } else if (typeof origin === 'string' && origin.length <= ORIGIN_MAX && allowed.includes(origin)) {
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Vary', 'Origin');
    if (trustedOrigin) reply.header('Access-Control-Allow-Credentials', 'true');
  } else if (typeof origin === 'string') {
    return;
  }
  reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, X-Ack-Timeout, X-File-Name, X-Avatar-Revision, X-Op-Id, X-Plan-Account');
  reply.header('Access-Control-Expose-Headers', 'Content-Disposition, Retry-After, X-Op-Replay');
  reply.header('Access-Control-Max-Age', String(CORS_MAX_AGE_S));
}

/** Mark cookies Secure on the configured HTTPS site even if a proxy loses X-Forwarded-Proto.
 * Do not force Secure for unrelated local HTTP hosts used during development. */
export function isHttps(req: FastifyRequest, publicUrl: string | null = null): boolean {
  if (req.protocol === 'https') return true;
  if (!publicUrl || !req.headers.host) return false;
  try {
    const canonical = new URL(publicUrl);
    if (canonical.protocol !== 'https:') return false;
    // Prefer the external browser origin when the proxy rewrites the Host header.
    if (req.headers.origin === canonical.origin) return true;
    return canonical.host === new URL(`http://${req.headers.host}`).host;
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
    const origin = req.headers.origin;
    const trustedOrigin = typeof origin === 'string' && origin !== 'null' &&
      (origin === `${req.protocol}://${req.headers.host}` || origin === deps.cfg.publicUrl ||
        (deps.cfg.corsOrigins !== '*' && deps.cfg.corsOrigins.includes(origin)));
    applyCors(req, reply, deps.cfg.corsOrigins, trustedOrigin);
    // An untrusted origin may call public endpoints or authenticate with a bearer token.
    // Block cookie reads and writes even when the other origin happens to be on the same site.
    const cookieChange = req.routeOptions.url === '/api/auth/login' || req.routeOptions.url === '/api/auth/logout';
    if (origin && !trustedOrigin && (cookieChange ||
      (req.headers.cookie?.includes(`${deps.accounts.cookieName}=`) && !req.headers.authorization?.startsWith(BEARER)))) {
      const body: ApiErrorBody = { error: { code: 'forbidden', message: 'This browser origin cannot use the session cookie' } };
      return reply.code(403).send(body);
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cache-Control', 'no-store');
    if (req.url === HEALTH || req.url === LIVE) return;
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
    // CORS controls which responses scripts can read; it does not prevent a browser from
    // sending an unsafe request. Independently reject foreign origins for cookie sessions.
    // Bearer clients are not subject to browser cookie CSRF protections.
    const bearer = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith(BEARER);
    const usesCookie = !bearer && typeof req.cookies[deps.accounts.cookieName] === 'string';
    const unsafe = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
    if (usesCookie && unsafe && !cookieOriginAllowed(req.headers.origin, req.protocol, req.headers.host, deps.cfg.corsOrigins, deps.cfg.publicUrl)) throw forbidden();
    const config = req.routeOptions.config;
    // Unknown addresses answer 404 (without asking for a session first)
    if (req.routeOptions.url === undefined) return;
    if (req.routeOptions.url === HEALTH || req.routeOptions.url === LIVE || req.routeOptions.url === '/api/ping') return;
    if (req.routeOptions.url !== '/api/auth/logout' && await backupMaintenance(deps.db.kysely).catch(() => true))
      throw unavailable('unavailable', 'The database is unavailable or in maintenance. Try again shortly.', { retryAfterS: 5 });
    const token = sessionToken(req, deps.accounts.cookieName);
    if (config.public) {
      // Public routes still know who is signed in (for the statistics)
      if (token && req.routeOptions.url !== HEALTH && req.routeOptions.url !== '/api/ping') {
        const verified = deps.accounts.verify(token);
        // Always allow the browser to clear its cookie, including during a database outage.
        req.user = req.routeOptions.url === '/api/auth/logout' ? await verified.catch(() => null) : await verified;
      }
      return;
    }
    const user = await deps.accounts.verify(token);
    const expectedAccount = req.headers['x-plan-account'];
    if (!user || (expectedAccount !== undefined && expectedAccount !== user.uid)) throw unauthorized();
    const allowed = config.roles ?? 'user';
    if (allowed !== 'any' && user.role !== allowed) throw forbidden();
    req.user = user;
  });

  app.addHook('onResponse', async (req) => {
    if (req.url !== HEALTH && req.url !== LIVE) deps.ipStats.hit(req.ip, req.user?.id ?? null);
  });

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) {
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
