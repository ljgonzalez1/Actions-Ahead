import { RATE_LIMITS } from '@plan/config';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody, RateLimiter } from '../input.ts';

/**
 * The PostgreSQL backup panel (AP2_BACKUP_*), administrator only:
 *   GET    /api/admin/backup                  state, last good copy, pending changes, stall, task
 *   POST   /api/admin/backup/enable           { confirmTarget }  turn on (full clone first; idempotent)
 *   POST   /api/admin/backup/disable          turn off (idempotent)
 *   POST   /api/admin/backup/reclone          { confirmTarget }  wipe and clone again
 *   POST   /api/admin/backup/retry            retry a stalled batch now
 *   GET    /api/admin/backup/restore/preview  the point a restore goes back to and what it loses
 *   POST   /api/admin/backup/restore          { point, acknowledgeLoss: true, allowMissingObjects? }
 *   DELETE /api/admin/backup/return-point     discard the return point of the last restore
 * These routes keep working while a restore holds the write barrier.
 */
export function backupRoutes(app: FastifyInstance, deps: AppDeps): void {
  const admin = { config: { roles: 'admin' as const } };
  const writes = new RateLimiter(RATE_LIMITS.adminWrites.windowMs, RATE_LIMITS.adminWrites.max);
  const take = (req: { user: { id: number } | null }) => writes.take(String(req.user?.id ?? 0));
  const actor = (req: FastifyRequest) => {
    const u = userOf(req);
    return { id: u.id, username: u.username };
  };
  const svc = deps.pgBackup;

  app.get('/api/admin/backup', admin, async () => svc.status());
  app.post('/api/admin/backup/enable', admin, async (req) => {
    take(req);
    return svc.enable(actor(req), objectBody(req.body), req.ip);
  });
  app.post('/api/admin/backup/disable', admin, async (req) => {
    take(req);
    return svc.disable(actor(req), req.ip);
  });
  app.post('/api/admin/backup/reclone', admin, async (req) => {
    take(req);
    return svc.reclone(actor(req), objectBody(req.body), req.ip);
  });
  app.post('/api/admin/backup/retry', admin, async (req) => {
    take(req);
    return svc.retry(actor(req), req.ip);
  });
  app.get('/api/admin/backup/restore/preview', admin, async () => svc.restorePreview());
  app.post('/api/admin/backup/restore', admin, async (req) => {
    take(req);
    return svc.restore(actor(req), objectBody(req.body), req.ip);
  });
  app.delete('/api/admin/backup/return-point', admin, async (req) => {
    take(req);
    return svc.discardReturnPoint(actor(req), req.ip);
  });
}
