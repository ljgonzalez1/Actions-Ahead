import { createHmac } from 'node:crypto';
import { DEVICE_ID, withinReplayWindow, type OfflineAnchor } from '@plan/core';
import { sameSecret } from '../db/util.ts';
import { conflict } from './errors.ts';

export const offlineConflict = () => conflict('state-conflict', 'The offline change requires review before it can be applied');

function sign(secret: string, userId: number, anchor: Omit<OfflineAnchor, 'token'>): string {
  return createHmac('sha256', secret).update(JSON.stringify(['offline-v8', userId, anchor.planUid, anchor.device, anchor.at])).digest('base64url');
}

export function issueOfflineAnchor(secret: string, userId: number, planUid: string, device: unknown): OfflineAnchor | undefined {
  if (typeof device !== 'string' || !DEVICE_ID.test(device)) return undefined;
  const anchor = { at: Date.now(), planUid, device };
  return { ...anchor, token: sign(secret, userId, anchor) };
}

export function verifyOfflineWrite(secret: string, userId: number, planUid: string, head: { seq: number; hash: string }, input: unknown): void {
  if (input === undefined) return;
  const reject = () => conflict('state-conflict', 'The offline change requires review before it can be applied');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw reject();
  const { anchor, seq, hash } = input as Record<string, unknown>;
  if (seq !== head.seq || hash !== head.hash || !anchor || typeof anchor !== 'object' || Array.isArray(anchor)) throw reject();
  const { at, token, device, planUid: base } = anchor as Record<string, unknown>;
  if (base !== planUid || typeof at !== 'number' || typeof device !== 'string' || !DEVICE_ID.test(device) ||
    typeof token !== 'string' || token.length !== 43 || !withinReplayWindow(at, Date.now()) ||
    !sameSecret(token, sign(secret, userId, { at, device, planUid }))) throw reject();
}
