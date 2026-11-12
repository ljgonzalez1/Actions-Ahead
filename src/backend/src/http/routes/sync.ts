import { DEVICES, RATE_LIMITS, UID_PATTERN } from '@plan/config';
import type { SyncHelloResponse } from '@plan/core/offline';
import type { FastifyInstance } from 'fastify';
import { Devices } from '../../services/devices.ts';
import { readSyncEpoch } from '../../services/epoch.ts';
import { conflict, invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody, RateLimiter } from '../input.ts';

/**
 * Reconciliation of the changes saved offline (AP2_OFFLINE_SINCRONIZAR, AP2_OFFLINE_CONFLICTO).
 *
 *  POST /api/sync/hello   the authenticated compatibility check before a queue is replayed: server
 *                         time, epoch, the plan's revision, accepted versions, the verdict on the
 *                         client's anchor (the six-hour rule) and a new anchor.
 *
 * The queued commands themselves go through the ordinary routes of changes (POST /api/plan/edit,
 * POST /api/state/intent) with their own «X-Op-Id» (a lost answer is recovered with
 * GET /api/ops/:id, never applied twice) plus two headers checked by `installSyncGuards`:
 *  · X-Device-Id: the device that wrote them (it must belong to the account);
 *  · X-Sync-Epoch: the epoch they were written on (another one: 409 «epoch-mismatch», the
 *    revisions of a previous generation of the data never authorize a write).
 */

const EPOCH = /^[0-9a-f]{32}$/;
const ANCHOR_MAX = 1024;
const COUNT_MAX = 1_000_000;

const intIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
/** A version of the file format as the app writes it («0.8.3»): digits separated by dots */
const isVersion = (v: unknown): v is string => typeof v === 'string' && v.length <= 32 && /^\d+(\.\d+){0,3}$/.test(v);

export function syncRoutes(app: FastifyInstance, deps: AppDeps): void {
  const hellos = new RateLimiter(RATE_LIMITS.syncChecks.windowMs, RATE_LIMITS.syncChecks.max);

  app.post('/api/sync/hello', async (req): Promise<SyncHelloResponse> => {
    const me = userOf(req);
    hellos.take(`${me.id}|${req.ip}`);
    const b = objectBody(req.body);
    const device = Devices.uuidOf(b['device']);
    const plan = b['plan'];
    if (typeof plan !== 'string' || !UID_PATTERN.test(plan)) throw invalidBody('plan');
    const anchor = b['anchor'];
    if (anchor !== null && anchor !== undefined && (typeof anchor !== 'string' || anchor.length > ANCHOR_MAX)) throw invalidBody('anchor');
    if (b['commandVersion'] !== undefined && !intIn(b['commandVersion'], 1, COUNT_MAX)) throw invalidBody('commandVersion');
    if (b['formatVersion'] !== undefined && !isVersion(b['formatVersion'])) throw invalidBody('formatVersion');
    if (b['pending'] !== undefined && !intIn(b['pending'], 0, COUNT_MAX)) throw invalidBody('pending');
    return deps.anchors.hello(me, { device, plan, anchor: typeof anchor === 'string' ? anchor : null });
  });
}

/**
 * Checks of every request that carries them (installed before the routes, after the session):
 * the device must belong to the signed-in account, and a change prepared on another epoch is
 * refused before it runs (nothing is registered nor written).
 */
export function installSyncGuards(app: FastifyInstance, deps: AppDeps): void {
  app.addHook('preHandler', async (req) => {
    const user = req.user;
    if (!user || req.routeOptions.url === undefined) return;
    const device = req.headers[DEVICES.header];
    if (device !== undefined && user.role === 'user') await deps.devices.resolve(user.id, Devices.uuidOf(device, DEVICES.header));
    const epoch = req.headers[DEVICES.epochHeader];
    if (epoch === undefined || !req.routeOptions.config.op) return;
    if (typeof epoch !== 'string' || !EPOCH.test(epoch)) throw invalidBody(DEVICES.epochHeader);
    const current = await readSyncEpoch(deps.db.kysely);
    if (current !== epoch) throw conflict('epoch-mismatch', 'This change was prepared on another generation of the data (a restore or a new instance)', { params: { epoch: current } });
  });
}
