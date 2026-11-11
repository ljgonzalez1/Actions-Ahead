import { FORMAT_VERSION, OFFLINE_SYNC } from '@plan/config';
import type { AnchorToken, AnchorVerdict, SyncHelloResponse } from '@plan/core/offline';
import { withinReplayWindow } from '@plan/core/offline';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/connection.ts';
import { nowIso } from '../db/util.ts';
import type { Devices } from './devices.ts';
import { readSyncEpoch } from './epoch.ts';
import { notFound } from './errors.ts';

/**
 * The anchor of the six-hour rule (section 3, «Reloj de la desconexión y regla de seis horas»).
 *
 * While a device has authenticated access to a plan and is reconciled (nothing waiting in its
 * queue), it asks for a confirmed point: the UTC time of THIS server, the account, the device, the
 * plan, its revision and the synchronization epoch, signed with a key of the instance (HMAC-SHA256,
 * shared by every replica) and also recorded in `sync_anchors`. When the device goes offline it
 * keeps the last point it got as the conservative start of the episode (it may be earlier than the
 * real cut, never later). On reconnection, an authenticated hello presents it: the server checks
 * the signature, the scope (account, device, plan) and the epoch, and computes the time elapsed
 * with its own clock only — the clock, time zone or sleep of the phone never take part:
 *
 *     elapsed = server_now − anchor.server_time      replay only if 0 ≤ elapsed ≤ 21 600 s
 *
 * A missing, foreign, forged or pre-restore anchor, or one in the future of the server, never
 * authorizes an automatic replay: the queue goes to review.
 */

const TOKEN_VERSION = 1;
const KEY_CONTEXT = 'action-plan:sync-anchor:v1';
/** Longest token accepted (a few hundred bytes are enough) */
const TOKEN_MAX = 1024;

interface AnchorPayload {
  v: number;
  /** Account uid */
  a: string;
  /** Device uuid */
  d: string;
  /** Plan uid */
  p: string;
  /** Server time (ms since the epoch, UTC) */
  t: number;
  /** Revision of the plan */
  r: number;
  /** Synchronization epoch */
  e: string;
}

export interface AnchorScope {
  account: string;
  device: string;
  plan: string;
  epoch: string;
}

export interface AnchorCheck {
  verdict: AnchorVerdict;
  elapsedMs: number | null;
  confirmedAt: string | null;
}

const b64 = (s: string | Buffer): string => Buffer.from(s).toString('base64url');

function isPayload(v: unknown): v is AnchorPayload {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return o['v'] === TOKEN_VERSION && typeof o['a'] === 'string' && typeof o['d'] === 'string' && typeof o['p'] === 'string' && typeof o['e'] === 'string' && Number.isSafeInteger(o['t']) && Number.isSafeInteger(o['r']);
}

export class SyncAnchors {
  private key: Buffer | null = null;

  constructor(
    private readonly db: Db,
    private readonly devices: Devices,
    private readonly secret: () => Promise<string>,
    /** The server clock (tests move it) */
    private readonly now: () => number = Date.now,
  ) {}

  private async signer(): Promise<Buffer> {
    this.key ??= createHmac('sha256', await this.secret())
      .update(KEY_CONTEXT)
      .digest();
    return this.key;
  }

  private async sign(body: string): Promise<string> {
    return createHmac('sha256', await this.signer())
      .update(body)
      .digest('base64url');
  }

  /** A signed anchor for this moment (recorded for the device and the plan as its last one) */
  async issue(userId: number, scope: AnchorScope, rev: number, atMs = this.now()): Promise<AnchorToken> {
    const payload: AnchorPayload = { v: TOKEN_VERSION, a: scope.account, d: scope.device, p: scope.plan, t: atMs, r: rev, e: scope.epoch };
    const body = b64(JSON.stringify(payload));
    const token = `${body}.${await this.sign(body)}`;
    const serverTime = new Date(atMs).toISOString();
    await this.db.kysely
      .insertInto('sync_anchors')
      .values({ user_id: userId, device_uuid: scope.device, plan_uid: scope.plan, server_time: serverTime, rev, epoch: scope.epoch, updated_at: nowIso() })
      .onConflict((oc) => oc.columns(['device_uuid', 'plan_uid']).doUpdateSet({ user_id: userId, server_time: serverTime, rev, epoch: scope.epoch, updated_at: nowIso() }))
      .execute();
    return { token, serverTime, rev, epoch: scope.epoch };
  }

  /** The verdict on a token presented by a client (the server clock decides) */
  async check(token: string | null, expected: AnchorScope, nowMs = this.now()): Promise<AnchorCheck> {
    if (!token) return { verdict: 'missing', elapsedMs: null, confirmedAt: null };
    const parts = token.length <= TOKEN_MAX ? token.split('.') : [];
    if (parts.length !== 2 || !parts[0] || !parts[1]) return { verdict: 'invalid', elapsedMs: null, confirmedAt: null };
    const [body, sig] = parts as [string, string];
    const want = Buffer.from(await this.sign(body));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return { verdict: 'invalid', elapsedMs: null, confirmedAt: null };
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return { verdict: 'invalid', elapsedMs: null, confirmedAt: null };
    }
    if (!isPayload(payload)) return { verdict: 'invalid', elapsedMs: null, confirmedAt: null };
    const confirmedAt = new Date(payload.t).toISOString();
    if (payload.a !== expected.account || payload.d !== expected.device || payload.p !== expected.plan) return { verdict: 'scope', elapsedMs: null, confirmedAt };
    if (payload.e !== expected.epoch) return { verdict: 'epoch', elapsedMs: null, confirmedAt };
    const elapsedMs = nowMs - payload.t;
    if (elapsedMs < 0) return { verdict: 'clock', elapsedMs, confirmedAt };
    return { verdict: withinReplayWindow(elapsedMs) ? 'fresh' : 'stale', elapsedMs, confirmedAt };
  }

  /**
   * The authenticated compatibility hello (POST /api/sync/hello): the server time, the epoch, the
   * plan's revision and head, what the server accepts, the verdict on the client's anchor and a new
   * anchor for now (kept by the client only once its queue is reconciled).
   */
  async hello(user: { id: number; uid: string }, body: { device: string; plan: string; anchor: string | null }): Promise<SyncHelloResponse> {
    await this.devices.resolve(user.id, body.device);
    const nowMs = this.now();
    const [epoch, plan] = await Promise.all([readSyncEpoch(this.db.kysely), this.db.kysely.selectFrom('plans').select(['uid', 'rev', 'seq', 'seq_hash']).where('user_id', '=', user.id).executeTakeFirst()]);
    if (!plan) throw notFound('not-found', 'This account has no plan');
    // The anchor is checked against the plan the queue was written for (another plan: «scope»)
    const anchor = await this.check(body.anchor, { account: user.uid, device: body.device, plan: body.plan, epoch }, nowMs);
    const next = await this.issue(user.id, { account: user.uid, device: body.device, plan: plan.uid, epoch }, Number(plan.rev), nowMs);
    await this.db.kysely
      .updateTable('devices')
      .set({ last_seen_at: new Date(nowMs).toISOString() })
      .where('uuid', '=', body.device)
      .execute();
    return {
      serverTime: new Date(nowMs).toISOString(),
      serverTimeMs: nowMs,
      epoch,
      account: user.uid,
      plan: { uid: plan.uid, rev: Number(plan.rev), seq: Number(plan.seq), hash: plan.seq_hash },
      device: { uuid: body.device },
      compatible: { commandVersions: [OFFLINE_SYNC.commandVersion], formatVersion: FORMAT_VERSION, ready: true },
      anchor,
      next,
    };
  }
}
