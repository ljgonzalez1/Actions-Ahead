import { RATE_LIMITS, type AttachmentOwnerKind } from '@plan/config';
import { AVATAR_MAX_INPUT, avatarRevision } from '../../services/avatars.ts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { deadlineFor } from '../../services/ack.ts';
import { invalidBody } from '../../services/errors.ts';
import { toSessionUser } from '../../services/accounts.ts';
import { userOf, type AppDeps } from '../context.ts';
import { disposition, RateLimiter } from '../input.ts';

const UID = /^[A-Za-z0-9]{64}$/;
const NAME_HEADER_MAX = 600;

/**
 * Files of the steps and lines. Uploads are raw bodies (the file itself) with its name in «X-File-Name»
 * (URI-encoded) and its type in Content-Type: no multipart parsing. Downloads always carry the
 * stored name and a fixed type, and a sandboxing policy: the content never runs in the site.
 */
export function attachmentRoutes(app: FastifyInstance, deps: AppDeps, maxBytes: number): void {
  const uploads = new RateLimiter(RATE_LIMITS.attachmentUploads.windowMs, RATE_LIMITS.attachmentUploads.max);
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: maxBytes }, (_req, body, done) => done(null, body));

  const uid = (v: string): string => {
    if (!UID.test(v)) throw invalidBody('uid');
    return v;
  };


  /** Avatar media always comes from a private, authorization-checked endpoint. */
  const sendAvatar = async (accountId: number, reply: import('fastify').FastifyReply) => {
    const image = await deps.avatars.read(accountId);
    if (!image) return reply.code(404).send({ error: { code: 'not-found', message: 'Avatar not found' } });
    reply.header('Content-Type', 'image/webp');
    reply.header('Cache-Control', 'private, no-store');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    return reply.send(image);
  };
  app.get('/api/me/avatar', { config: { roles: 'any' } }, async (req, reply) => sendAvatar(userOf(req).id, reply));
  app.get<{ Params: { id: string } }>('/api/admin/users/:id/avatar', { config: { roles: 'admin' } }, async (req, reply) => {
    if (!/^[1-9]\d*$/.test(req.params.id)) throw invalidBody('id');
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id)) throw invalidBody('id');
    return sendAvatar(id, reply);
  });
  /** A raw upload is normalized on the server, not trusted because of its MIME header. */
  app.put('/api/me/avatar', { bodyLimit: AVATAR_MAX_INPUT, config: { roles: 'any' } }, async (req) => {
    const me = userOf(req);
    uploads.take(`avatar:${me.id}`);
    if (!Buffer.isBuffer(req.body)) throw invalidBody('body');
    const rawRevision = req.headers['x-avatar-revision'];
    const revision = avatarRevision(typeof rawRevision === 'string' && rawRevision.trim() !== '' ? Number(rawRevision) : null);
    const updated = await deps.avatars.replace(me.id, me.uid, revision, req.body);
    deps.accounts.forget(me.id);
    await deps.audit.log(me, 'avatar-update', '', req.ip).catch((e: unknown) => deps.log.warn(`Avatar audit failed after commit: ${String(e)}`));
    return { ...updated, user: toSessionUser((await deps.accounts.byId(me.id, true))!) };
  });
  app.delete('/api/me/avatar', { config: { roles: 'any' } }, async (req) => {
    const me = userOf(req);
    const rawRevision = req.headers['x-avatar-revision'];
    const revision = avatarRevision(typeof rawRevision === 'string' && rawRevision.trim() !== '' ? Number(rawRevision) : null);
    const updated = await deps.avatars.replace(me.id, me.uid, revision, null);
    deps.accounts.forget(me.id);
    await deps.audit.log(me, 'avatar-remove', '', req.ip).catch((e: unknown) => deps.log.warn(`Avatar audit failed after commit: ${String(e)}`));
    return { ...updated, user: toSessionUser((await deps.accounts.byId(me.id, true))!) };
  });

  /** The same upload for a step and for a line (same limits) */
  const upload = (kind: AttachmentOwnerKind) => async (req: FastifyRequest<{ Params: { owner: string } }>) => {
    const me = userOf(req);
    uploads.take(String(me.id));
    const raw = String(req.headers['x-file-name'] ?? '').slice(0, NAME_HEADER_MAX);
    let name: string;
    try {
      name = decodeURIComponent(raw);
    } catch {
      throw invalidBody('x-file-name');
    }
    if (!Buffer.isBuffer(req.body)) throw invalidBody('body');
    const mime = String(req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    return deps.attachments.upload(me, { kind, uid: uid(req.params.owner) }, name, mime, req.body, deadlineFor(req, deps.cfg, 'major'), req.ip);
  };
  app.post<{ Params: { owner: string } }>('/api/steps/:owner/attachments', { bodyLimit: maxBytes, config: { op: true } }, upload('step'));
  app.post<{ Params: { owner: string } }>('/api/lines/:owner/attachments', { bodyLimit: maxBytes, config: { op: true } }, upload('line'));

  app.get<{ Params: { uid: string }; Querystring: { inline?: string } }>('/api/attachments/:uid', { config: { media: true } }, async (req, reply) => {
    const me = userOf(req);
    const f = await deps.attachments.download(me.id, uid(req.params.uid));
    reply.header('Content-Type', f.meta.mime === 'text/plain' || f.meta.mime === 'text/markdown' ? `${f.meta.mime}; charset=utf-8` : f.meta.mime);
    reply.header('Content-Disposition', disposition(req.query.inline === '1' ? 'inline' : 'attachment', f.meta.storedName));
    reply.header('Content-Security-Policy', "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    reply.header('Cache-Control', 'private, no-store');
    return reply.send(f.data);
  });

  app.get<{ Params: { uid: string } }>('/api/attachments/:uid/thumb', { config: { media: true } }, async (req, reply) => {
    const me = userOf(req);
    const t = await deps.attachments.thumb(me.id, uid(req.params.uid));
    if (!t) return reply.code(404).send({ error: { code: 'not-found', message: 'No thumbnail' } });
    reply.header('Content-Type', 'image/webp');
    reply.header('Cache-Control', 'private, no-store');
    return reply.send(t);
  });

  app.delete<{ Params: { uid: string } }>('/api/attachments/:uid', { config: { op: true } }, async (req) => deps.attachments.remove(userOf(req), uid(req.params.uid), deadlineFor(req, deps.cfg, 'minor'), req.ip));
}
