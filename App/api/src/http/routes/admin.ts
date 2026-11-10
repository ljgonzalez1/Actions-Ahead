import { AUDIT_LOG, AVATAR, MAIL, RATE_LIMITS } from '@plan/config';
import type { FastifyInstance } from 'fastify';
import { changeBackup, databaseBackupStatus } from '../../services/backup/admin.ts';
import { conflict, invalidBody, notFound } from '../../services/errors.ts';
import { toSessionUser } from '../../services/accounts.ts';
import { mailAddress } from '../../services/smtpSettings.ts';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody, RateLimiter } from '../input.ts';

/** The administrator: accounts and requests, activity log, IP addresses and database trimming */
export function adminRoutes(app: FastifyInstance, deps: AppDeps): void {
  const admin = { config: { roles: 'admin' as const } };
  const mailWrite = { ...admin, bodyLimit: 64 * 1024 };
  const writes = new RateLimiter(RATE_LIMITS.adminWrites.windowMs, RATE_LIMITS.adminWrites.max);
  const idOf = (v: string): number => {
    const n = Number.parseInt(v, 10);
    if (!Number.isInteger(n) || n <= 0) throw invalidBody('id');
    return n;
  };
  const take = (req: { user: { id: number } | null }) => writes.take(String(req.user?.id ?? 0));
  const messageId = (actor: number, value: unknown) => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(value)) throw invalidBody('id');
    return `admin-message:${actor}:${value}`;
  };

  app.get('/api/admin/users', admin, async () => ({ users: await deps.accounts.adminList() }));
  app.get<{ Params: { id: string } }>('/api/admin/users/:id/avatar', admin, async (req, reply) => {
    const target = await deps.accounts.byId(idOf(req.params.id), true);
    if (!target || target.role !== 'user') throw notFound();
    const image = await deps.avatars.read(target.avatar_key);
    return reply.type(AVATAR.mime).header('Cache-Control', 'private, no-store').send(image);
  });
  app.post('/api/admin/users', admin, async (req) => {
    take(req);
    return { user: await deps.accounts.adminCreate(userOf(req), objectBody(req.body), req.ip) };
  });
  app.patch<{ Params: { id: string } }>('/api/admin/users/:id', admin, async (req) => {
    take(req);
    const before = (await deps.accounts.adminList()).find((u) => u.id === idOf(req.params.id));
    const user = await deps.accounts.adminUpdate(userOf(req), idOf(req.params.id), objectBody(req.body), req.ip);
    if (before && before.username !== user.username) deps.backups.rename(before.username, user.username);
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
    const username = await deps.accounts.adminDelete(userOf(req), id, req.ip, async (trx, userId) => {
      userUid = await deps.plans.deleteUserData(trx, userId);
    });
    if (userUid) await deps.attachments.deleteUserObjects(userUid);
    await deps.audit.detach(id);
    deps.backups.trash(username);
    return reply.code(204).send();
  });

  app.get('/api/admin/audit', admin, async () => ({ entries: await deps.audit.list(AUDIT_LOG.keep) }));
  app.get('/api/admin/mail', admin, async () => deps.smtp.status());
  app.put('/api/admin/mail', mailWrite, async (req) => {
    take(req);
    const status = await deps.smtp.save(objectBody(req.body));
    await deps.audit.log(userOf(req), 'admin-mail-settings', '', req.ip);
    return status;
  });
  app.post('/api/admin/mail/test', mailWrite, async (req) => {
    take(req);
    const actor = userOf(req);
    return deps.smtp.sendCode(actor.id, toSessionUser(actor).locale, objectBody(req.body));
  });
  app.post('/api/admin/mail/verify', mailWrite, async (req) => {
    take(req);
    const status = await deps.smtp.verifyCode(userOf(req).id, objectBody(req.body));
    await deps.audit.log(userOf(req), 'admin-mail-verified', '', req.ip);
    return status;
  });
  app.post('/api/admin/mail/messages', mailWrite, async (req) => {
    take(req);
    const body = objectBody(req.body);
    const id = messageId(userOf(req).id, body['id']);
    const userId = body['userId'];
    if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId < 1) throw invalidBody('userId');
    const to = mailAddress(body['to'], 'to');
    const subject = typeof body['subject'] === 'string' ? body['subject'].trim() : '';
    const message = typeof body['message'] === 'string' ? body['message'].trim() : '';
    if (!subject || subject.length > MAIL.subjectMax || /[\r\n\u0000]/.test(subject)) throw invalidBody('subject');
    if (!message || message.length > 10_000 || /\u0000/.test(message)) throw invalidBody('message');
    const status = await deps.smtp.status();
    if (!status.settings?.enabled || !status.verifiedAt || !status.revision) throw conflict('feature-disabled', 'Enable and verify email before sending.');
    if (status.revision !== body['revision']) throw conflict('state-conflict', 'The SMTP settings changed. Review them before sending.');
    const out = await deps.db.kysely.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('users').select('email').where('id', '=', userId).where('role', '=', 'user').executeTakeFirst();
      if (!user || user.email !== to) throw conflict('state-conflict', 'The recipient address changed. Review the account before sending.');
      const html = `<p style="white-space:pre-wrap">${message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`;
      return deps.mailOutbox.enqueue(trx, id, 'admin-message', { recipient: userId, revision: status.revision!, message: { to, subject, text: message, html } });
    });
    deps.mailOutbox.start();
    return out;
  });
  app.get<{ Params: { id: string } }>('/api/admin/mail/messages/:id', admin, async (req) => deps.mailOutbox.receipt(messageId(userOf(req).id, req.params.id)));
  app.get('/api/admin/ips', admin, async () => {
    await deps.ipStats.flush();
    return { rows: await deps.ipStats.list() };
  });
  app.get('/api/admin/backup', admin, async () => databaseBackupStatus(deps.db.kysely));
  app.post('/api/admin/backup', admin, async (req) => {
    take(req);
    const { action, target, generation } = objectBody(req.body);
    if (action !== 'enable' && action !== 'disable' && action !== 'reclone') throw invalidBody('action');
    if (typeof target !== 'string' || target.length > 512 || typeof generation !== 'number' || !Number.isInteger(generation)) throw invalidBody('target');
    const status = await changeBackup(deps.db, action, target, generation);
    await deps.audit.log(userOf(req), 'admin-backup', action, req.ip);
    return status;
  });
  app.post('/api/admin/trim/preview', admin, async () => deps.trim.preview());
  app.post('/api/admin/trim/apply', admin, async (req) => {
    take(req);
    return deps.trim.apply(userOf(req), objectBody(req.body)['token'], req.ip);
  });
}
