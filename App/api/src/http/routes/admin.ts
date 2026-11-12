import { AUDIT_LOG, RATE_LIMITS } from '@plan/config';
import { readReplicationBackup, setReplicationBackupEnabled } from '../../services/replicationBackup.ts';
import { backupMailVerified, confirmBackupMailVerification, requestBackupMailVerification } from '../../services/backupAlertMail.ts';
import type { FastifyInstance } from 'fastify';
import { invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody, RateLimiter } from '../input.ts';

/** The administrator: accounts and requests, activity log, IP addresses and database trimming */
export function adminRoutes(app: FastifyInstance, deps: AppDeps): void {
  const admin = { config: { roles: 'admin' as const } };
  const writes = new RateLimiter(RATE_LIMITS.adminWrites.windowMs, RATE_LIMITS.adminWrites.max);
  const idOf = (v: string): number => {
    const n = Number.parseInt(v, 10);
    if (!Number.isInteger(n) || n <= 0) throw invalidBody('id');
    return n;
  };
  const take = (req: { user: { id: number } | null }) => writes.take(String(req.user?.id ?? 0));

  app.get('/api/admin/backup', admin, async () => ({ backup: await readReplicationBackup(deps.db), emailVerified: await backupMailVerified(deps.db, deps.cfg) }));
  app.post('/api/admin/backup/mail/request', admin, async (req) => {
    take(req);
    await requestBackupMailVerification(deps.db, deps.cfg, deps.log);
    return { requested: true };
  });
  app.post('/api/admin/backup/mail/confirm', admin, async (req) => {
    take(req);
    await confirmBackupMailVerification(deps.db, deps.cfg, objectBody(req.body)['code']);
    return { verified: true };
  });
  app.put('/api/admin/backup', admin, async (req) => {
    take(req);
    const body = objectBody(req.body);
    if (typeof body['enabled'] !== 'boolean') throw invalidBody('enabled');
    const expectedGeneration = body['generation'];
    if (typeof expectedGeneration !== 'number' || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1) throw invalidBody('generation');
    const backup = await setReplicationBackupEnabled(deps.db, body['enabled'], expectedGeneration);
    await deps.audit.log(userOf(req), 'backup-toggle', body['enabled'] ? 'enabled' : 'disabled', req.ip);
    return { backup };
  });

  app.get('/api/admin/users', admin, async () => ({ users: await deps.accounts.adminList() }));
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
  app.get('/api/admin/ips', admin, async () => {
    await deps.ipStats.flush();
    return { rows: await deps.ipStats.list() };
  });
  app.post('/api/admin/trim/preview', admin, async () => deps.trim.preview());
  app.post('/api/admin/trim/apply', admin, async (req) => {
    take(req);
    return deps.trim.apply(userOf(req), objectBody(req.body)['token'], req.ip);
  });
}
