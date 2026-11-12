import { HTTP_CACHE, RATE_LIMITS, type AttachmentOwnerKind } from '@plan/config';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { deadlineFor } from '../../services/ack.ts';
import { invalidBody } from '../../services/errors.ts';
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
    reply.header('Cache-Control', `private, max-age=${HTTP_CACHE.attachmentMaxAgeS}, immutable`);
    return reply.send(f.data);
  });

  app.get<{ Params: { uid: string } }>('/api/attachments/:uid/thumb', { config: { media: true } }, async (req, reply) => {
    const me = userOf(req);
    const t = await deps.attachments.thumb(me.id, uid(req.params.uid));
    if (!t) return reply.code(404).send({ error: { code: 'not-found', message: 'No thumbnail' } });
    reply.header('Content-Type', 'image/webp');
    reply.header('Cache-Control', `private, max-age=${HTTP_CACHE.attachmentMaxAgeS}, immutable`);
    return reply.send(t);
  });

  app.delete<{ Params: { uid: string } }>('/api/attachments/:uid', { config: { op: true } }, async (req) => deps.attachments.remove(userOf(req), uid(req.params.uid), deadlineFor(req, deps.cfg, 'minor'), req.ip));
}
