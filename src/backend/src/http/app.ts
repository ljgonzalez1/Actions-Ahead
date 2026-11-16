import { requestSeverity } from '../services/errorReports.ts';
import cookie from '@fastify/cookie';
import { API_ROUTE, IMAGE, KIB, SERVER } from '@plan/config';
import type { ApiErrorBody } from '@plan/core';
import Fastify, { LogController, type FastifyError, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { CookieSameSite } from '../config/env.ts';
import { isHostAllowed, type AllowedHosts } from '../config/hosts.ts';
import { sameSecret } from '../db/util.ts';
import { AppError, forbidden, unauthorized } from '../services/errors.ts';
import { asMaintenanceError, installMaintenanceGate } from '../services/maintenance.ts';
import type { AppDeps } from './context.ts';
import { sameHostAsOrigin } from './origins.ts';
import { accountRoutes } from './routes/account.ts';
import { adminRoutes } from './routes/admin.ts';
import { backupRoutes } from './routes/backup.ts';
import { attachmentRoutes } from './routes/attachments.ts';
import { authRoutes } from './routes/auth.ts';
import { avatarRoutes } from './routes/avatars.ts';
import { planRoutes } from './routes/plan.ts';
import { errorRoutes } from './routes/errors.ts';
import { publicRoutes } from './routes/public.ts';
import { noteRoutes } from './routes/notes.ts';
import { shareRoutes } from './routes/shares.ts';
import { errorAnswer } from './answer.ts';
import { installOps, opRoutes } from './ops.ts';
import { deviceRoutes } from './routes/devices.ts';
import { installSyncGuards, syncRoutes } from './routes/sync.ts';
import { transitionRoutes } from './routes/transitions.ts';
import { uploadRoutes } from './routes/uploads.ts';
import { searchRoutes } from './routes/search.ts';
import { draftRoutes } from './routes/drafts.ts';

/**
 * HTTP server (Fastify): the API under /api, behind the gateway (nginx), which balances the
 * requests among the API instances. The site is served by the web containers.
 *
 *  · Requests must come through the gateway: it adds a secret header (x-gateway-key) that the API
 *    checks (the health check excepted, used by Docker inside the container).
 *  · Only the hosts of ALLOWED_HOSTS (or of the administration, REQ_NETWORK_PANEL) are answered.
 *  · CORS (REQ_URL_SERVICES): CORS_ORIGINS (default «*»: any origin may call the API); the site
 *    itself, opened on any allowed host, is always answered. Browsers only send cookies with CORS
 *    to exact origins, so credentials are allowed only for the origin of the site (PUBLIC_APP_URL)
 *    and the origins listed in CORS_ORIGINS; any other origin gets the answer without credentials.
 *    The session travels in a cookie (the site on the API's own address, SameSite=
 *    SESSION_COOKIE_SAMESITE) or as «Authorization: Bearer» (the app talking to an address of
 *    PUBLIC_API_URL on another origin, REQ_API_CHAIN, and other clients). Pictures and files read
 *    by an address also accept a short key «?media=» (routes marked media).
 *  · CSRF: a change (POST, PUT, PATCH, DELETE) signed in with the cookie whose «Origin» is neither
 *    the API's own origin (host and port) nor a credentialed one is refused (403 origin-not-allowed).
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

const normalizeOrigin = (o: string): string => o.replace(/\/+$/, '').toLowerCase();

/**
 * CORS headers (REQ_URL_SERVICES). `credentialed`: the exact origins that may send the session
 * cookie (the site's and those of CORS_ORIGINS); with «*», other origins are answered without
 * Access-Control-Allow-Credentials, so a browser never reads an answer made with someone's cookie.
 */
export function applyCors(req: FastifyRequest, reply: FastifyReply, allowed: '*' | string[], credentialed: readonly string[] = [], siteHosts: AllowedHosts | null = null): void {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.length < ORIGIN_MAX) {
    const o = normalizeOrigin(origin);
    const withCredentials = credentialed.includes(o);
    // The site opened on a host of an explicit ALLOWED_HOSTS calls the API with «Authorization: Bearer» (no cookie)
    const ownSite = siteHosts !== null && !siteHosts.any && /^https?:\/\//.test(o) && isHostAllowed(siteHosts, o.replace(/^https?:\/\//, ''));
    if (allowed !== '*' && !withCredentials && !ownSite && !allowed.map(normalizeOrigin).includes(o)) return;
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Vary', 'Origin');
    if (withCredentials) reply.header('Access-Control-Allow-Credentials', 'true');
  } else if (allowed === '*') reply.header('Access-Control-Allow-Origin', '*');
  reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  reply.header('Access-Control-Allow-Headers', `Content-Type, Authorization, X-Requested-With, X-Ack-Timeout, X-File-Name, X-Op-Id, X-Device-Id, X-Sync-Epoch, If-Match, If-None-Match, ${API_ROUTE.transportHeader}`);
  reply.header('Access-Control-Expose-Headers', 'Content-Disposition, Retry-After, X-Op-Replay, ETag, X-Plan-Rev');
  reply.header('Access-Control-Max-Age', String(CORS_MAX_AGE_S));
}

/** The request came over HTTPS (directly or through the gateway): only then is the cookie «Secure» */
export const isHttps = (req: FastifyRequest): boolean => req.protocol === 'https';

/** Options of the session cookie: SameSite from SESSION_COOKIE_SAMESITE («none» is always Secure, as browsers require) */
export function sessionCookieOptions(req: FastifyRequest, sameSite: CookieSameSite, maxAgeS: number): { path: string; httpOnly: true; sameSite: CookieSameSite; secure: boolean; maxAge: number } {
  return { path: '/', httpOnly: true, sameSite, secure: sameSite === 'none' || isHttps(req), maxAge: maxAgeS };
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF (REQ_URL_SERVICES): a change made with the session cookie must come from the API's own
 * origin or from a credentialed origin. Requests without «Origin» (tools, curl, same-origin GETs)
 * and requests with «Authorization: Bearer» (no cookie involved) are not concerned.
 */
export function originAllowedForCookie(req: FastifyRequest, credentialed: readonly string[]): boolean {
  if (!UNSAFE_METHODS.has(req.method)) return true;
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || origin === '') return true;
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith(BEARER)) return true;
  const o = normalizeOrigin(origin);
  if (o === 'null') return false;
  if (credentialed.includes(o)) return true;
  return sameHostAsOrigin(o, req.headers.host) || sameHostAsOrigin(o, forwardedHost(req));
}

/** X-Forwarded-Host of the gateway (its first value) */
function forwardedHost(req: FastifyRequest): string | undefined {
  const h = req.headers['x-forwarded-host'];
  const v = Array.isArray(h) ? h[0] : h;
  return typeof v === 'string' ? v.split(',')[0]?.trim() : undefined;
}

/** The account of a short key «?media=» (REQ_API_CHAIN): signed by this API, not expired, of the current session version and data generation */
async function mediaUser(deps: AppDeps, req: FastifyRequest) {
  const raw = (req.query as Record<string, unknown> | undefined)?.[API_ROUTE.mediaParam];
  const id = deps.identity.mediaAccount(raw);
  if (id === null) return null;
  const generation = await deps.accounts.authGeneration();
  const u = await deps.accounts.byId(id);
  if (!u || u.status !== 'active' || !deps.identity.mediaValid(String(raw), u, generation)) return null;
  return u;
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
    logController: new LogController({ disableRequestLogging: deps.cfg.logLevel !== 'debug' && deps.cfg.logLevel !== 'trace' }),
    routerOptions: { maxParamLength: SERVER.maxParamLength },
  });

  app.decorateRequest('user', null);
  void app.register(cookie);

  app.addHook('onRequest', async (req, reply) => {
    // The lists in force: .env, or those of the administration (REQ_NETWORK_PANEL)
    const net = deps.network.current();
    applyCors(req, reply, net.corsOrigins, net.credentialed, net.allowedHosts);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Cache-Control', 'no-store');
    if (req.url === HEALTH) return;
    // Only through the gateway
    if (deps.gatewayKey) {
      const given = req.headers[SERVER.gatewayHeader];
      if (typeof given !== 'string' || !sameSecret(given, deps.gatewayKey)) {
        const body: ApiErrorBody = { error: { code: 'gateway', message: 'Requests must come through the gateway' } };
        return reply.code(403).send(body);
      }
    }
    if (!isHostAllowed(net.allowedHosts, req.headers.host)) {
      const body: ApiErrorBody = { error: { code: 'host-not-allowed', message: 'This address is not allowed', params: { host: String(req.headers.host ?? '').slice(0, ORIGIN_MAX) } } };
      return reply.code(421).send(body);
    }
  });
  // While a restore holds the write barrier every replica answers writes with 503 «maintenance» (REQ_BACKUP_RESTORE)
  installMaintenanceGate(app, deps.maintenance);
  app.options('/*', { config: { public: true } }, async (_req, reply) => reply.code(204).send());

  // Session and role
  app.addHook('preHandler', async (req) => {
    const config = req.routeOptions.config;
    // Unknown addresses answer 404 (without asking for a session first)
    if (req.routeOptions.url === undefined) return;
    const token = sessionToken(req, deps.accounts.cookieName);
    if (token && !originAllowedForCookie(req, deps.network.current().credentialed))
      throw new AppError(403, 'origin-not-allowed', 'Changes signed in with the session cookie must come from the site itself (or an origin of CORS_ORIGINS)', { params: { origin: String(req.headers.origin ?? '').slice(0, ORIGIN_MAX) } });
    if (config.public) {
      // Public routes still know who is signed in (for the statistics)
      if (token) req.user = await deps.accounts.verify(token);
      return;
    }
    const user = token ? await deps.accounts.verify(token) : config.media ? await mediaUser(deps, req) : null;
    if (!user) throw unauthorized();
    const allowed = config.roles ?? 'user';
    if (allowed !== 'any' && user.role !== allowed) throw forbidden();
    req.user = user;
  });

  app.addHook('onResponse', async (req) => {
    if (req.url !== HEALTH) deps.ipStats.hit(req.ip, req.user?.id ?? null);
  });

  app.setErrorHandler((raw: FastifyError | AppError, req, reply) => {
    // A write refused by the database during a restore is answered like the barrier of the gate
    const err = asMaintenanceError(raw) ?? raw;
    if (err instanceof AppError) {
      if (err.status === 401) reply.clearCookie(deps.accounts.cookieName, { path: '/' });
      if (err.extra.retryAfterS) reply.header('Retry-After', String(err.extra.retryAfterS));
    }
    const a = errorAnswer(err, req);
    const severity = requestSeverity(err, a.status);
    if (severity !== 'minor' || a.status >= 500) {
      void deps.errorReports.report(err, severity, {
        source: 'request',
        ref: req.id,
        request: { method: req.method, path: req.url.split('?')[0] ?? req.url, route: req.routeOptions.url ?? null, status: a.status, id: req.id, ip: req.ip, user: req.user ? { id: req.user.id, username: req.user.username, role: req.user.role } : null },
      });
    }
    return reply.code(a.status).send(a.body);
  });

  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: { code: 'not-found', message: 'That API address does not exist' } } satisfies ApiErrorBody));

  // Routes of changes ({ config: { op: true } }) can be asked about (X-Op-Id): before the routes
  installOps(app, deps);
  // Offline: the device of a request belongs to its account; writes of another epoch are refused
  installSyncGuards(app, deps);

  void app.register(async (api) => {
    publicRoutes(api, deps);
    errorRoutes(api, deps);
    opRoutes(api, deps);
    authRoutes(api, deps);
    accountRoutes(api, deps);
    planRoutes(api, deps);
    transitionRoutes(api, deps);
    searchRoutes(api, deps);
    draftRoutes(api, deps);
    shareRoutes(api, deps);
    noteRoutes(api, deps);
    deviceRoutes(api, deps);
    syncRoutes(api, deps);
    adminRoutes(api, deps);
    backupRoutes(api, deps);
  });
  // Raw file uploads get their own content parsers (encapsulated in this plugin)
  void app.register(async (files) => attachmentRoutes(files, deps, IMAGE.maxInputBytes + UPLOAD_SLACK));
  // Profile pictures are raw bodies too (REQ_AVATAR_*)
  void app.register(async (pictures) => avatarRoutes(pictures, deps));
  // The plan as YAML: download, multipart/JSON upload with byte counting (REQ_LIMIT_YAML), in their own scope
  void app.register(async (yaml) => uploadRoutes(yaml, deps));

  return app;
}
