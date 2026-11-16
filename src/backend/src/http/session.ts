import { API_ROUTE } from '@plan/config';
import type { SessionGrant } from '@plan/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserRow } from '../services/accounts.ts';
import { sessionCookieOptions } from './app.ts';
import type { AppDeps } from './context.ts';

/**
 * REQ_API_CHAIN: how a new session reaches the app. The site on the API's own address keeps it in
 * the cookie (HttpOnly); the app that talks to an address of PUBLIC_API_URL on another origin asks
 * with «X-Session-Transport: bearer» and receives it in the answer, with the short key of the
 * addresses of pictures and files and the key with which it checks the other addresses.
 */
export const wantsBearer = (req: FastifyRequest): boolean => String(req.headers[API_ROUTE.transportHeader.toLowerCase()] ?? '').trim().toLowerCase() === API_ROUTE.transportBearer;

/** The keys that come with every session handed in the answer (and are renewed by /api/auth/me) */
export async function sessionKeys(deps: Pick<AppDeps, 'identity' | 'accounts'>, u: UserRow): Promise<Pick<SessionGrant, 'media' | 'proofKey'>> {
  return { media: deps.identity.mediaToken(u, await deps.accounts.authGeneration()), proofKey: await deps.identity.proofKey(u.id) };
}

/** Starts a session for the account: the cookie, or (bearer) the grant to put in the answer */
export async function startSession(req: FastifyRequest, reply: FastifyReply, deps: Pick<AppDeps, 'accounts' | 'cfg' | 'identity'>, u: UserRow): Promise<SessionGrant | undefined> {
  const { token, maxAgeS } = await deps.accounts.issueSession(u);
  if (wantsBearer(req)) return { token, maxAgeS, ...(await sessionKeys(deps, u)) };
  reply.setCookie(deps.accounts.cookieName, token, sessionCookieOptions(req, deps.cfg.cookieSameSite, maxAgeS));
  return undefined;
}
