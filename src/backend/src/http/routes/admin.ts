import { MAIL_SETTINGS, RATE_LIMITS } from '@plan/config';
import type { AuditResponse, MailOutboxResponse, MailTestResponse, SessionResponse } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { toSessionUser } from '../../services/accounts.ts';
import { invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody, RateLimiter } from '../input.ts';

/**
 * The administrator: accounts and requests, activity log, IP addresses and database trimming; and in
 * v0.8.1 its own profile (AP2_ADMIN_PERFIL), the mail settings with their test and verification, the
 * outbox and messages to users (AP2_CORREO_*), and the storage: inventory, purge, reconciliation and
 * the deletion log (AP2_S3_RECORTAR, AP2_S3_REFERENCIAS).
 */
export function adminRoutes(app: FastifyInstance, deps: AppDeps): void {
  const admin = { config: { roles: 'admin' as const } };
  const writes = new RateLimiter(RATE_LIMITS.adminWrites.windowMs, RATE_LIMITS.adminWrites.max);
  const idOf = (v: string): number => {
    const n = Number.parseInt(v, 10);
    if (!Number.isInteger(n) || n <= 0) throw invalidBody('id');
    return n;
  };
  const take = (req: { user: { id: number } | null }) => writes.take(String(req.user?.id ?? 0));

  app.get('/api/admin/users', admin, async () => ({ users: await deps.accounts.adminList() }));
  app.post('/api/admin/users', admin, async (req) => {
    take(req);
    return { user: await deps.accounts.adminCreate(userOf(req), objectBody(req.body), req.ip) };
  });
  app.patch<{ Params: { id: string } }>('/api/admin/users/:id', admin, async (req) => {
    take(req);
    const user = await deps.accounts.adminUpdate(userOf(req), idOf(req.params.id), objectBody(req.body), req.ip);
    return { user };
  });
  app.put<{ Params: { id: string } }>('/api/admin/users/:id/password', admin, async (req, reply) => {
    take(req);
    await deps.accounts.adminPassword(userOf(req), idOf(req.params.id), objectBody(req.body)['password'], req.ip);
    return reply.code(204).send();
  });
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/approve', admin, async (req) => {
    take(req);
    return { user: await deps.accounts.adminApprove(userOf(req), idOf(req.params.id), req.ip) };
  });
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/freeze', admin, async (req) => {
    take(req);
    return { user: await deps.accounts.adminFreeze(userOf(req), idOf(req.params.id), true, req.ip) };
  });
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/unfreeze', admin, async (req) => {
    take(req);
    return { user: await deps.accounts.adminFreeze(userOf(req), idOf(req.params.id), false, req.ip) };
  });
  /** Deletes an account (or rejects a request) with everything it owns */
  app.delete<{ Params: { id: string } }>('/api/admin/users/:id', admin, async (req, reply) => {
    take(req);
    let userUid: string | null = null;
    const id = idOf(req.params.id);
    await deps.accounts.adminDelete(userOf(req), id, req.ip, async (trx, userId) => {
      // Its objects (files, thumbnails, avatar, the picture of a request) lose their references and are queued
      userUid = await deps.plans.deleteUserData(trx, userId);
      await deps.avatars.forgetUser(trx, userId);
    });
    if (userUid) await deps.attachments.deleteUserObjects(userUid);
    await deps.audit.detach(id);
    return reply.code(204).send();
  });

  // AP2_LOG_RODANTE: the administration and the latest actions of every account, together
  app.get('/api/admin/audit', admin, async () => ({ entries: await deps.audit.adminView(), keep: deps.audit.keep }) satisfies AuditResponse);
  app.get('/api/admin/ips', admin, async () => {
    await deps.ipStats.flush();
    return { rows: await deps.ipStats.list() };
  });
  app.post('/api/admin/trim/preview', admin, async () => deps.trim.preview());
  app.post('/api/admin/trim/apply', admin, async (req) => {
    take(req);
    return deps.trim.apply(userOf(req), objectBody(req.body)['token'], req.ip);
  });

  /* ───────── the administrator's own profile (AP2_ADMIN_PERFIL) ───────── */

  app.put('/api/admin/profile', admin, async (req) => {
    take(req);
    const u = await deps.accounts.setAdminProfile(userOf(req), objectBody(req.body), req.ip);
    return { user: toSessionUser(u) } satisfies SessionResponse;
  });

  /* ───────── network: allowed hosts, addresses of the API, CORS (AP2_RED_PANEL) ───────── */

  app.get('/api/admin/network', admin, async (req) => deps.network.panel(req.headers.host));
  app.put('/api/admin/network', admin, async (req) => {
    take(req);
    return deps.network.save(userOf(req), objectBody(req.body), req.headers.host, req.ip);
  });

  /* ───────── mail settings, test, verification, outbox (AP2_CORREO_PANEL, AP2_CORREO_VERIFICAR) ───────── */

  app.get('/api/admin/mail', admin, async () => deps.mailSettings.view());
  app.put('/api/admin/mail', admin, async (req) => {
    take(req);
    return deps.mailSettings.save(userOf(req), objectBody(req.body), req.ip);
  });
  app.post('/api/admin/mail/test', admin, async (req) => {
    take(req);
    const b = objectBody(req.body);
    const me = userOf(req);
    const attempt = await deps.mailSettings.startTest(b['to'], b['revision']);
    const queued = await deps.mail.testCode(deps.db.kysely, attempt, me.locale);
    const delivery = await deps.outbox.deliverNow(queued.id);
    await deps.audit.log(me, 'mail-test', `revision ${attempt.revision}: ${delivery.status}`, req.ip);
    return { attempt: { attemptId: attempt.attemptId, to: attempt.to, expiresAt: attempt.expiresAt, attemptsLeft: MAIL_SETTINGS.code.attemptsMax }, delivery } satisfies MailTestResponse;
  });
  app.post('/api/admin/mail/verify', admin, async (req) => {
    take(req);
    const b = objectBody(req.body);
    return deps.mailSettings.verify(userOf(req), b['attemptId'], b['code'], req.ip);
  });
  app.get('/api/admin/mail/outbox', admin, async () => ({ entries: await deps.outbox.list() }) satisfies MailOutboxResponse);
  app.post<{ Params: { id: string } }>('/api/admin/mail/outbox/:id/retry', admin, async (req) => {
    take(req);
    return { entry: await deps.outbox.retry(idOf(req.params.id)) };
  });

  /* ───────── messages to users (AP2_CORREO_MENSAJES) ───────── */

  app.post('/api/admin/mail/messages/preview', admin, async (req) => deps.messages.preview(objectBody(req.body)));
  app.post('/api/admin/mail/messages', admin, async (req) => {
    take(req);
    return deps.messages.send(userOf(req), objectBody(req.body), req.ip);
  });

  /* ───────── storage: inventory, purge, reconciliation, deletion log (AP2_S3_RECORTAR) ───────── */

  app.get('/api/admin/storage', admin, async () => deps.storage.summary());
  app.post('/api/admin/storage/preview', admin, async (req) => {
    take(req);
    return deps.purge.preview(userOf(req));
  });
  app.post('/api/admin/storage/purge', admin, async (req) => {
    take(req);
    return deps.purge.purge(userOf(req), objectBody(req.body)['token'], req.ip);
  });
  app.post('/api/admin/storage/reconcile', admin, async (req) => {
    take(req);
    return deps.storage.reconcile();
  });
  app.get('/api/admin/storage/deletions', admin, async () => ({ entries: await deps.storage.deletionLog() }));
  app.post('/api/admin/storage/deletions/retry', admin, async (req) => {
    take(req);
    return deps.purge.retryPending(userOf(req), req.ip);
  });
}
