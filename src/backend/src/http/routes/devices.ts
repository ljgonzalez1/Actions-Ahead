import { RATE_LIMITS, UID_PATTERN } from '@plan/config';
import type { DevicePrefsResponse, DeviceRegisterResponse, DevicesResponse } from '@plan/core/offline';
import type { FastifyInstance } from 'fastify';
import { readSyncEpoch } from '../../services/epoch.ts';
import { Devices } from '../../services/devices.ts';
import { invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody, RateLimiter } from '../input.ts';

/**
 * Devices of the signed-in account and their own view preferences (AP2_DISPOSITIVO_UUID,
 * AP2_DISPOSITIVO_AUTH, AP2_VISTA_DISPOSITIVO). Every route resolves the device and checks it
 * belongs to the session's account; the session decides what can be read or changed.
 *
 *  POST   /api/devices                          register (idempotent) → { device, created, epoch }
 *  GET    /api/devices                          the account's devices
 *  DELETE /api/devices/:uuid                    forget one (its preferences and anchors too)
 *  GET    /api/devices/:uuid/prefs/:planUid     its view preferences for a plan (version 0: none)
 *  PUT    /api/devices/:uuid/prefs/:planUid     save them { version, data } (another version: 409)
 */
export function deviceRoutes(app: FastifyInstance, deps: AppDeps): void {
  // Registrations and saves of preferences share the budget of the synchronization checks
  const writes = new RateLimiter(RATE_LIMITS.syncChecks.windowMs, RATE_LIMITS.syncChecks.max);
  const planParam = (v: string): string => {
    if (!UID_PATTERN.test(v)) throw invalidBody('plan');
    return v;
  };

  app.post('/api/devices', async (req): Promise<DeviceRegisterResponse> => {
    const me = userOf(req);
    writes.take(`${me.id}|devices`);
    const b = objectBody(req.body);
    const uuid = Devices.uuidOf(b['uuid'], 'uuid');
    const r = await deps.devices.register(me.id, uuid, b['label'], b['platform']);
    return { ...r, epoch: await readSyncEpoch(deps.db.kysely) };
  });

  app.get('/api/devices', async (req): Promise<DevicesResponse> => ({ devices: await deps.devices.list(userOf(req).id) }));

  app.delete<{ Params: { uuid: string } }>('/api/devices/:uuid', async (req, reply) => {
    const me = userOf(req);
    await deps.devices.forget(me.id, Devices.uuidOf(req.params.uuid, 'uuid'));
    return reply.code(204).send();
  });

  app.get<{ Params: { uuid: string; plan: string } }>('/api/devices/:uuid/prefs/:plan', async (req): Promise<DevicePrefsResponse> => {
    const me = userOf(req);
    return { prefs: await deps.devices.readPrefs(me.id, Devices.uuidOf(req.params.uuid, 'uuid'), planParam(req.params.plan)) };
  });

  app.put<{ Params: { uuid: string; plan: string } }>('/api/devices/:uuid/prefs/:plan', async (req): Promise<DevicePrefsResponse> => {
    const me = userOf(req);
    writes.take(`${me.id}|prefs`);
    const b = objectBody(req.body);
    return { prefs: await deps.devices.savePrefs(me.id, Devices.uuidOf(req.params.uuid, 'uuid'), planParam(req.params.plan), b['version'], b['data']) };
  });
}
