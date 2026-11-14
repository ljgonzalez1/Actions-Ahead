import { AVATAR, CALENDAR_GROUPS, HOUR_CYCLES, isCalendarGroup, SETTINGS_FOLDERS, SETUP_STEPS, TEXT_SIZE_STEPS, type HourCyclePref, type SettingsFolder, type SetupStep, type TextSize } from '@plan/config';
import type { ActivityResponse, SessionResponse, UserPrefs } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { toSessionUser } from '../../services/accounts.ts';
import { PROFILE_BODY_MAX } from '../../services/avatars.ts';
import { appendChange } from '../../services/changes.ts';
import { badRequest } from '../../services/errors.ts';
import { withAccount } from '../../db/util.ts';
import { deadlineFor } from '../../services/ack.ts';
import { isHttps } from '../app.ts';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody, RateLimiter } from '../input.ts';

const PREF_THEMES = ['system', 'light', 'dark'];
const PREF_CALENDAR = ['month', 'week', 'list'];
const PREF_PHONE = ['diagram', 'board', 'calendar'];
const ACTIVITY_MAX = 100;

/** Preferences received from the network: only known keys and values */
export function readPrefs(input: unknown, current: UserPrefs): UserPrefs {
  const b = objectBody(input);
  const out: UserPrefs = { ...current };
  if (typeof b['theme'] === 'string' && PREF_THEMES.includes(b['theme'])) out.theme = b['theme'] as UserPrefs['theme'];
  if (typeof b['celebrate'] === 'boolean') out.celebrate = b['celebrate'];
  if (typeof b['localReminders'] === 'boolean') out.localReminders = b['localReminders'];
  if (typeof b['calendarMode'] === 'string' && PREF_CALENDAR.includes(b['calendarMode'])) out.calendarMode = b['calendarMode'] as UserPrefs['calendarMode'];
  // Known groups only, each once, in their own order
  if (Array.isArray(b['calendarHide']) && b['calendarHide'].length <= CALENDAR_GROUPS.length * 2) {
    const hide = new Set(b['calendarHide'].filter(isCalendarGroup));
    out.calendarHide = CALENDAR_GROUPS.filter((g) => hide.has(g));
  }
  if (typeof b['phoneView'] === 'string' && PREF_PHONE.includes(b['phoneView'])) out.phoneView = b['phoneView'] as UserPrefs['phoneView'];
  if (b['tab'] === null || (typeof b['tab'] === 'string' && /^[A-Za-z0-9]{64}$/.test(b['tab']))) out.tab = b['tab'] as string | null;
  const isSize = (v: unknown): v is TextSize => typeof v === 'string' && (TEXT_SIZE_STEPS as readonly string[]).includes(v);
  if (isSize(b['textPhone'])) out.textPhone = b['textPhone'];
  if (isSize(b['textDesktop'])) out.textDesktop = b['textDesktop'];
  if (isSize(b['uiPhone'])) out.uiPhone = b['uiPhone'];
  if (isSize(b['uiDesktop'])) out.uiDesktop = b['uiDesktop'];
  if (typeof b['hourCycle'] === 'string' && (HOUR_CYCLES as readonly string[]).includes(b['hourCycle'])) out.hourCycle = b['hourCycle'] as HourCyclePref;
  if (typeof b['setup'] === 'string' && (SETUP_STEPS as readonly string[]).includes(b['setup'])) out.setup = b['setup'] as SetupStep;
  if (typeof b['folders'] === 'object' && b['folders'] !== null && !Array.isArray(b['folders'])) {
    const folders: Partial<Record<SettingsFolder, boolean>> = { ...(current.folders ?? {}) };
    for (const [k, v] of Object.entries(b['folders'] as Record<string, unknown>)) if ((SETTINGS_FOLDERS as readonly string[]).includes(k) && typeof v === 'boolean') folders[k as SettingsFolder] = v;
    out.folders = folders;
  }
  return out;
}

/** The signed-in account: session, language, preferences, profile, password, tokens, push, history */
export function accountRoutes(app: FastifyInstance, deps: AppDeps): void {
  const any = { config: { roles: 'any' as const } };

  // Read again (not from the few seconds of cache): with several instances, another one may have just
  // changed the preferences or the profile, and a reload must show them
  app.get('/api/auth/me', any, async (req) => ({ user: toSessionUser(userOf(req)) }) satisfies SessionResponse);

  app.put('/api/me/locale', any, async (req) => {
    const u = await deps.accounts.setLocale(userOf(req), objectBody(req.body)['locale']);
    return { user: toSessionUser(u) } satisfies SessionResponse;
  });

  /**
   * Preferences travel with the account (every device) and reach the other devices as a change. A
   * request changes some of them, merged into the ones the database has now: with several instances,
   * the cached account of this one may be a few seconds old, and merging there would undo a recent change.
   */
  app.put('/api/me/prefs', { config: { roles: 'any', op: true } }, async (req) => {
    const me = userOf(req);
    // A body that is not an object is refused before taking the lock of the account
    readPrefs(req.body, toSessionUser(me).prefs);
    if (me.role === 'admin') {
      const now = (await deps.accounts.byId(me.id, true)) ?? me;
      return { user: toSessionUser(await deps.accounts.setPrefs(me, readPrefs(req.body, toSessionUser(now).prefs))) } satisfies SessionResponse;
    }
    const deadline = deadlineFor(req, deps.cfg, 'minor');
    const head = await withAccount(deps.db, me.id, deadline.remaining(), async (trx) => {
      const now = (await deps.accounts.byId(me.id, true, trx)) ?? me;
      const u = await deps.accounts.setPrefs(me, readPrefs(req.body, toSessionUser(now).prefs), trx);
      const h = await appendChange(trx, me.id, { kind: 'account', user: toSessionUser(u) });
      deadline.check();
      return { h, u };
    });
    deps.accounts.forget(me.id);
    return { user: toSessionUser(head.u), seq: head.h.seq, hash: head.h.hash };
  });

  app.put('/api/me/profile', { ...any, bodyLimit: PROFILE_BODY_MAX }, async (req) => {
    const u = await deps.accounts.setProfile(userOf(req), objectBody(req.body), req.ip);
    return { user: toSessionUser(u) } satisfies SessionResponse;
  });
  app.get('/api/me/avatar', any, async (req, reply) => {
    const user = await deps.accounts.byId(userOf(req).id, true);
    const image = await deps.avatars.read(user?.avatar_key ?? null);
    return reply.type(AVATAR.mime).header('Cache-Control', 'private, no-store').send(image);
  });

  app.post('/api/me/password', any, async (req, reply) => {
    const b = objectBody(req.body);
    const u = await deps.accounts.changePassword(userOf(req), b['current'], b['next'], req.ip);
    // The other sessions end; this one gets a new token
    const { token, maxAgeS } = await deps.accounts.issueSession(u);
    reply.setCookie(deps.accounts.cookieName, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: isHttps(req, deps.cfg.publicUrl), maxAge: maxAgeS });
    return reply.code(204).send();
  });

  app.get('/api/me/tokens', async (req) => ({ tokens: await deps.accounts.listTokens(userOf(req)) }));
  app.post('/api/me/tokens', async (req) => {
    const b = objectBody(req.body);
    return deps.accounts.createToken(userOf(req), b['name'], b['days'], req.ip);
  });
  app.delete<{ Params: { id: string } }>('/api/me/tokens/:id', async (req, reply) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id)) throw badRequest('invalid-body', 'Invalid request (id)', { params: { field: 'id' } });
    await deps.accounts.revokeToken(userOf(req), id, req.ip);
    return reply.code(204).send();
  });

  app.get('/api/me/activity', async (req) => ({ entries: await deps.audit.list(ACTIVITY_MAX, userOf(req).id) }) satisfies ActivityResponse);

  /* Push notifications */
  const pushTests = new RateLimiter(60_000, 5);
  app.get<{ Querystring: { device?: string; endpointHash?: string } }>('/api/push/status', async (req) =>
    deps.push.status(userOf(req).id, req.query.device, req.query.endpointHash));
  app.get('/api/push/key', async (_req, reply) => {
    const k = deps.push.publicKey();
    if (!k) return reply.code(503).send({ error: { code: 'push-disabled', message: 'Notifications are not available' } });
    return k;
  });
  app.post('/api/push/subscribe', async (req, reply) => {
    await deps.push.subscribe(userOf(req).id, req.body);
    return reply.code(204).send();
  });
  app.post('/api/push/unsubscribe', async (req, reply) => {
    const { device, endpointHash } = objectBody(req.body);
    await deps.push.unsubscribe(userOf(req).id, device, endpointHash);
    return reply.code(204).send();
  });
  app.post('/api/push/test', async (req) => {
    const user = userOf(req);
    pushTests.take(String(user.id));
    return { sent: await deps.push.test(user.id, user.uid, user.locale, objectBody(req.body)['device']) };
  });
}
