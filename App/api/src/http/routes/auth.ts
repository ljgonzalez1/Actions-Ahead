import { DEVICE_ID, type SessionResponse, type TokenCreated } from '@plan/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { toSessionUser, type UserRow } from '../../services/accounts.ts';
import { PROFILE_BODY_MAX } from '../../services/avatars.ts';
import { badRequest } from '../../services/errors.ts';
import { isHttps } from '../app.ts';
import type { AppDeps } from '../context.ts';
import { cleanLine, objectBody } from '../input.ts';

/** Sign-in and sign-out, account requests, tokens for apps and (prepared) password reset */
export function authRoutes(app: FastifyInstance, deps: AppDeps): void {
  const setSession = async (req: FastifyRequest, reply: FastifyReply, u: UserRow) => {
    const { token, maxAgeS } = await deps.accounts.issueSession(u);
    reply.setCookie(deps.accounts.cookieName, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: isHttps(req, deps.cfg.publicUrl), maxAge: maxAgeS });
  };

  app.post('/api/auth/login', { config: { public: true } }, async (req, reply) => {
    const b = objectBody(req.body);
    const u = await deps.accounts.login(cleanLine(b['username'], 200), b['password'], req.ip);
    await setSession(req, reply, u);
    return { user: toSessionUser(u) } satisfies SessionResponse;
  });

  app.post('/api/auth/logout', { config: { public: true } }, async (req, reply) => {
    reply.clearCookie(deps.accounts.cookieName, { path: '/' });
    if (req.user) {
      const device = req.body && typeof req.body === 'object' && 'device' in req.body ? req.body.device : undefined;
      if (typeof device === 'string' && DEVICE_ID.test(device)) {
        await deps.push.unsubscribe(req.user.id, device).catch(() => req.log.warn('Could not revoke push for the signing-out device'));
      }
      await deps.audit.log(req.user, 'logout', '', req.ip);
    }
    return reply.code(204).send();
  });

  app.post('/api/auth/register', { config: { public: true }, bodyLimit: PROFILE_BODY_MAX }, async (req, reply) => {
    await deps.accounts.register(objectBody(req.body), req.ip);
    return reply.code(202).send({ status: 'pending' });
  });

  /** Native apps: a token for this device in exchange for the username and password */
  app.post('/api/auth/token', { config: { public: true } }, async (req) => {
    const b = objectBody(req.body);
    const r: TokenCreated = await deps.accounts.tokenFromPassword(cleanLine(b['username'], 200), b['password'], b['name'], b['days'], req.ip);
    return r;
  });

  app.post('/api/auth/password-reset', { config: { public: true } }, async (req, reply) => {
    const b = objectBody(req.body);
    const email = cleanLine(b['email'], 254);
    if (!email) throw badRequest('invalid-body', 'Invalid request (email)', { params: { field: 'email' } });
    await deps.accounts.requestReset(email, req.ip);
    // The same answer whether the address exists or not
    return reply.code(202).send({ status: 'sent' });
  });

  app.post('/api/auth/password-reset/confirm', { config: { public: true } }, async (req, reply) => {
    const b = objectBody(req.body);
    if (typeof b['token'] !== 'string' || typeof b['password'] !== 'string') throw badRequest('invalid-body', 'Invalid request', { params: { field: 'token' } });
    await deps.accounts.confirmReset(b['token'], b['password'], req.ip);
    return reply.code(204).send();
  });
}
