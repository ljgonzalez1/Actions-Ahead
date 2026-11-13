import { createHmac } from 'node:crypto';
import { DEVICE_ID, withinReplayWindow, type Head, type OfflineAnchor } from '@plan/core';
import { nowIso, sameSecret, type Q } from '../db/util.ts';
import { conflict } from './errors.ts';

export const offlineConflict = () => conflict('state-conflict', 'The offline change requires review before it can be applied');

function sign(secret: string, userId: number, anchor: Omit<OfflineAnchor, 'token'>): string {
  return createHmac('sha256', secret).update(JSON.stringify(['offline-v8', userId, anchor.planUid, anchor.epoch, anchor.device, anchor.at])).digest('base64url');
}

const validDevice = (device: unknown): device is string => typeof device === 'string' && DEVICE_ID.test(device);

export async function registerOfflineDevice(q: Q, userId: number, device: unknown): Promise<void> {
  if (!validDevice(device)) return;
  if (await registered(q, userId, device)) return;
  await q.insertInto('offline_devices').values({ user_id: userId, device_id: device, registered_at: nowIso() })
    .onConflict((oc) => oc.columns(['user_id', 'device_id']).doNothing()).execute();
}

async function registered(q: Q, userId: number, device: string): Promise<boolean> {
  return !!(await q.selectFrom('offline_devices').select('device_id').where('user_id', '=', userId).where('device_id', '=', device).executeTakeFirst());
}

export async function issueOfflineAnchor(q: Q, secret: string, userId: number, planUid: string, epoch: number, device: unknown): Promise<OfflineAnchor | undefined> {
  if (!validDevice(device) || !await registered(q, userId, device)) return undefined;
  const anchor = { at: Date.now(), planUid, epoch, device };
  return { ...anchor, token: sign(secret, userId, anchor) };
}

export async function verifyOfflineWrite(q: Q, secret: string, userId: number, planUid: string, epoch: number, input: unknown): Promise<Head> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw offlineConflict();
  const { anchor, seq, hash } = input as Record<string, unknown>;
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || typeof hash !== 'string' ||
    !(seq === 0 ? hash === '' : /^[a-f0-9]{64}$/.test(hash)) || !anchor || typeof anchor !== 'object' || Array.isArray(anchor)) throw offlineConflict();
  const { at, token, device, planUid: base, epoch: baseEpoch } = anchor as Record<string, unknown>;
  if (base !== planUid || baseEpoch !== epoch || typeof at !== 'number' || !validDevice(device) ||
    typeof token !== 'string' || token.length !== 43 || !withinReplayWindow(at, Date.now()) ||
    !sameSecret(token, sign(secret, userId, { at, device, planUid, epoch })) ||
    !await registered(q, userId, device)) throw offlineConflict();
  return { seq, hash };
}
