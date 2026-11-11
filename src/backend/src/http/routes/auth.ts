import type { PasswordResetCheckResponse, SessionResponse, TokenCreated } from '@plan/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { toSessionUser, type UserRow } from '../../services/accounts.ts';
import { badRequest } from '../../services/errors.ts';
import { sessionCookieOptions } from '../app.ts';
import type { AppDeps } from '../context.ts';
import { cleanLine, objectBody } from '../input.ts';

/** Sign-in and sign-out, account requests, tokens for apps and the password recovery by e-mail (AP2_RECUPERAR_CONTRASENA) */
export function authRoutes(app: FastifyInstance, deps: AppDeps): void {
  const setSession = async (req: FastifyRequest, reply: FastifyReply, u: UserRow) => {
    const { token, maxAgeS } = await deps.accounts.issueSession(u);
    reply.setCookie(deps.accounts.cookieName, token, sessionCookieOptions(req, deps.cfg.cookieSameSite, maxAgeS));
  };

  app.post('/api/auth/login', { config: { public: true } }, async (req, reply) => {
    const b = objectBody(req.body);
    const u = await deps.accounts.login(cleanLine(b['username'], 200), b['password'], req.ip);
    await setSession(req, reply, u);
    return { user: toSessionUser(u) } satisfies SessionResponse;
  });

  app.post('/api/auth/logout', { config: { public: true } }, async (req, reply) => {
    reply.clearCookie(deps.accounts.cookieName, { path: '/' });
    if (req.user) await deps.audit.log(req.user, 'logout', '', req.ip);
    return reply.code(204).send();
  });

  app.post('/api/auth/register', { config: { public: true } }, async (req, reply) => {
    await deps.accounts.register(objectBody(req.body), req.ip);
    return reply.code(202).send({ status: 'pending' });
  });

  /** Native apps: a token for this device in exchange for the username and password */
  app.post('/api/auth/token', { config: { public: true } }, async (req) => {
    const b = objectBody(req.body);
    const r: TokenCreated = await deps.accounts.tokenFromPassword(cleanLine(b['username'], 200), b['password'], b['name'], b['days'], req.ip);
    return r;
  });

  /** «Forgot your password?»: the same answer for every address (only while e-mail is enabled and verified) */
  app.post('/api/auth/password-reset', { config: { public: true } }, async (req, reply) => {
    const b = objectBody(req.body);
    const email = cleanLine(b['email'], 254);
    if (!email) throw badRequest('invalid-body', 'Invalid request (email)', { params: { field: 'email' } });
    await deps.recovery.request(email, req.ip);
    return reply.code(202).send({ status: 'sent' });
  });

  app.post('/api/auth/password-reset/check', { config: { public: true } }, async (req) => {
    const b = objectBody(req.body);
    return { valid: await deps.recovery.check(b['token']) } satisfies PasswordResetCheckResponse;
  });

  app.post('/api/auth/password-reset/confirm', { config: { public: true } }, async (req, reply) => {
    const b = objectBody(req.body);
    await deps.recovery.confirm(b['token'], b['password'], req.ip);
    return reply.code(204).send();
  });
}
