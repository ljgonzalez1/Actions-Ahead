import { ERROR_REPORTS, HOUR_MS } from '@plan/config';
import type { FastifyInstance } from 'fastify';
import { tooMany } from '../../services/errors.ts';
import type { ErrorSeverity } from '../../services/errorReports.ts';
import type { AppDeps } from '../context.ts';
import { objectBody, RateLimiter } from '../input.ts';

/**
 * Error reports (ERROR_REPORTS):
 *   POST /api/client-errors          an error of the site in a browser (public: it may happen before
 *                                    signing in), rate limited per address → 202 { ref }
 *   GET  /api/admin/error-reports    the daily limit of error e-mails, where it comes from, how many
 *                                    were sent today (administrator)
 *   PUT  /api/admin/error-reports    { dailyMax: 0…1000 | null } saves the limit (null: back to .env)
 */

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, max) : '');

/**
 * The severity of a browser report: critical when the site could not go on (its error page),
 * important when the whole screen failed (the start, or the outermost boundary), else minor
 */
export function clientSeverity(scope: string, where: string): ErrorSeverity {
  if (scope === 'fatal') return 'critical';
  return scope === 'app' || scope === 'start' || where === 'start' ? 'important' : 'minor';
}

export function errorRoutes(app: FastifyInstance, deps: AppDeps): void {
  const perIp = new RateLimiter(HOUR_MS, ERROR_REPORTS.clientPerIpPerHour);

  app.post('/api/client-errors', { config: { public: true }, bodyLimit: ERROR_REPORTS.clientBodyMaxBytes }, async (req, reply) => {
    if (!perIp.hit(req.ip)) throw tooMany(perIp.retryAfterS(req.ip));
    const b = objectBody(req.body);
    const err = new Error(text(b['message'], ERROR_REPORTS.messageMax) || '(no message)');
    err.name = text(b['name'], 80) || 'Error';
    err.stack = `${err.name}: ${err.message}\n${text(b['stack'], ERROR_REPORTS.stackMax)}`;
    const scope = text(b['scope'], 20);
    const where = text(b['where'], 200);
    const r = await deps.errorReports.report(err, clientSeverity(scope, where), {
      source: 'client',
      request: { method: 'BROWSER', path: text(b['page'], 300).split('?')[0] ?? '', id: req.id, ip: req.ip, user: req.user ? { id: req.user.id, username: req.user.username, role: req.user.role } : null },
      extra: { scope: scope || null, where: where || null, build: text(b['build'], 60) || null, version: text(b['version'], 40) || null, userAgent: text(req.headers['user-agent'], 300) || null },
    });
    return reply.code(202).send({ ref: r.ref });
  });

  const admin = { config: { roles: 'admin' as const } };
  app.get('/api/admin/error-reports', admin, async () => deps.errorReports.limit());
  app.put('/api/admin/error-reports', admin, async (req) => {
    const v = objectBody(req.body)['dailyMax'];
    return deps.errorReports.setLimit(v === null ? null : typeof v === 'number' ? v : Number.NaN);
  });
}
