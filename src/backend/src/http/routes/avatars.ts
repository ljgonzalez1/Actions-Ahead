import { AVATAR, HTTP_CACHE } from '@plan/config';
import { parseAvatarCrop, type AvatarCrop, type RegistrationAvatarResponse, type SessionResponse } from '@plan/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { toSessionUser } from '../../services/accounts.ts';
import { AppError, invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { RateLimiter } from '../input.ts';

/**
 * Profile pictures (REQ_AVATAR_UPLOAD, REQ_AVATAR_SIGNUP, REQ_AVATAR_SETTINGS, REQ_AVATAR_REPLACE).
 * Uploads are raw bodies (the picture itself, any image type: the server recognises it by its
 * content); the square chosen in the preview travels as «?x=&y=&size=» (fractions, see AvatarCrop)
 * and the revision the screen shows as «?rev=» (a change made elsewhere meanwhile is refused).
 *
 *   GET    /api/me/avatar                    the picture of the signed-in account (users and the administrator)
 *   PUT    /api/me/avatar?x&y&size&rev       replace it          → SessionResponse
 *   DELETE /api/me/avatar?rev                remove it           → SessionResponse
 *   POST   /api/auth/register/avatar?x&y&size  a picture for a request for an account (public) → { token, expiresAt }
 *   GET    /api/admin/users/:id/avatar       the picture of an account or request (administrator)
 */

const HOUR_MS = 3_600_000;
/** Multipart is not used: a little room on top of the largest picture */
const BODY_SLACK = 64 * 1024;

type CropQuery = { x?: string; y?: string; size?: string; rev?: string };

function cropOf(q: CropQuery): AvatarCrop | null {
  if (q.x === undefined && q.y === undefined && q.size === undefined) return null;
  const crop = parseAvatarCrop(q.x, q.y, q.size);
  if (!crop) throw invalidBody('crop');
  return crop;
}

function revOf(q: CropQuery): number | null {
  if (q.rev === undefined || q.rev === '') return null;
  if (!/^\d{1,9}$/.test(q.rev)) throw invalidBody('rev');
  return Number(q.rev);
}

function sendPicture(reply: FastifyReply, data: Buffer, versioned: boolean): FastifyReply {
  reply.header('Content-Type', 'image/webp');
  reply.header('Content-Security-Policy', "default-src 'none'; img-src 'self'");
  // The URL carries the revision («?v=»): a new picture is a new URL, so it may be cached
  reply.header('Cache-Control', versioned ? `private, max-age=${HTTP_CACHE.attachmentMaxAgeS}, immutable` : 'private, no-cache');
  return reply.send(data);
}

export function avatarRoutes(app: FastifyInstance, deps: AppDeps): void {
  const changes = new RateLimiter(60_000, AVATAR.changesPerMinute);
  const registrations = new RateLimiter(HOUR_MS, AVATAR.registrationUploadsPerHour);
  app.removeAllContentTypeParsers();
  // Any type: the content decides (an image that is not one is refused by the server)
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: AVATAR.maxInputBytes + BODY_SLACK }, (_req, body, done) => done(null, body));
  const body = (req: FastifyRequest): Buffer => {
    if (!Buffer.isBuffer(req.body)) throw invalidBody('body');
    return req.body;
  };
  const any = { config: { roles: 'any' as const } };

  app.get<{ Querystring: { v?: string } }>('/api/me/avatar', { config: { roles: 'any', media: true } }, async (req, reply) => sendPicture(reply, await deps.avatars.read(userOf(req).id), !!req.query.v));

  app.put<{ Querystring: CropQuery }>('/api/me/avatar', { ...any, bodyLimit: AVATAR.maxInputBytes + BODY_SLACK }, async (req) => {
    const me = userOf(req);
    changes.take(String(me.id));
    await deps.avatars.replace(me, body(req), cropOf(req.query), revOf(req.query), req.ip);
    deps.accounts.forget(me.id);
    return { user: toSessionUser((await deps.accounts.byId(me.id, true)) ?? me) } satisfies SessionResponse;
  });

  app.delete<{ Querystring: CropQuery }>('/api/me/avatar', any, async (req) => {
    const me = userOf(req);
    changes.take(String(me.id));
    await deps.avatars.remove(me, revOf(req.query), req.ip);
    deps.accounts.forget(me.id);
    return { user: toSessionUser((await deps.accounts.byId(me.id, true)) ?? me) } satisfies SessionResponse;
  });

  app.post<{ Querystring: CropQuery }>('/api/auth/register/avatar', { config: { public: true }, bodyLimit: AVATAR.maxInputBytes + BODY_SLACK }, async (req) => {
    if (!(await deps.accounts.registrationOpen(true))) throw new AppError(403, 'registration-closed', 'New accounts cannot be requested on this server');
    registrations.take(req.ip);
    return deps.avatars.uploadForRegistration(body(req), cropOf(req.query)) satisfies Promise<RegistrationAvatarResponse>;
  });

  app.get<{ Params: { id: string }; Querystring: { v?: string } }>('/api/admin/users/:id/avatar', { config: { roles: 'admin', media: true } }, async (req, reply) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) throw invalidBody('id');
    return sendPicture(reply, await deps.avatars.read(id), !!req.query.v);
  });
}
