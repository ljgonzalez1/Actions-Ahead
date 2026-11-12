import { SHARES, TAB_LIMITS } from '@plan/config';
import { evaluatePlan, validateShareCreate, type NodeRecord, type ShareHeadResponse, type ShareInfo, type ShareViewResponse } from '@plan/core';
import { describeShareStatus, shareDocument } from '@plan/core/file';
import { randomBytes } from 'node:crypto';
import type { Db } from '../db/connection.ts';
import type { Database } from '../db/schema.ts';
import type { Selectable } from 'kysely';
import { nowIso, parseJson, withAccount } from '../db/util.ts';
import type { Actor, Audit } from './audit.ts';
import { headOf } from './changes.ts';
import { AppError, badRequest, notFound } from './errors.ts';
import type { Plans } from './plans.ts';

/**
 * Read-only links to some tabs of a plan (APP_COMPARTIR, APP_LECTURA, APP_REVOCAR).
 *
 *  · The token: 16 lowercase letters and digits drawn with crypto (no bias), unique.
 *  · Every request of a viewer checks the link again: it exists, it was not revoked, it has not
 *    expired, and its tabs still exist. A revoked or expired link answers 410 at once, so a view
 *    already open stops receiving anything with its next check (APP_REVOCAR).
 *  · What it shows is built on the server from the tabs chosen only (shareDocument): nothing of
 *    the other tabs travels, not even what the shared lines depend on.
 */

type Row = Selectable<Database['shares']>;

export const shareGone = () => new AppError(410, 'share-gone', 'This link was revoked or has expired');
const shareMissing = () => notFound('share-not-found', 'There is no shared link like this');

/** A token: SHARES.tokenLength characters of SHARES.tokenAlphabet, without bias */
export function newShareToken(): string {
  const alphabet = SHARES.tokenAlphabet;
  const limit = 256 - (256 % alphabet.length);
  let out = '';
  while (out.length < SHARES.tokenLength) {
    for (const b of randomBytes(SHARES.tokenLength * 2)) {
      if (b < limit) out += alphabet[b % alphabet.length];
      if (out.length === SHARES.tokenLength) break;
    }
  }
  return out;
}

const tabsOf = (text: string): string[] => {
  const v = parseJson<unknown>(text, []);
  return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
};

/**
 * The public link of a token (AP2_COMPARTIR_RUTA): «{PUBLIC_APP_URL}/shr/{token}», on the same host
 * as the site. null without PUBLIC_APP_URL (the site builds it from the address it is opened on).
 * The token is checked again here: only a well-formed token ever becomes a link.
 */
export function buildShareUrl(publicAppUrl: string | null, token: string): string | null {
  if (!publicAppUrl || !SHARES.tokenPattern.test(token)) return null;
  return `${publicAppUrl.replace(/\/+$/, '')}${SHARES.routePrefix}/${token}`;
}

const info = (r: Row, publicAppUrl: string | null = null): ShareInfo => ({
  id: Number(r.id),
  token: r.token,
  label: r.label,
  tabs: tabsOf(r.tabs),
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  revokedAt: r.revoked_at,
  lastSeenAt: r.last_seen_at,
  url: buildShareUrl(publicAppUrl, r.token),
  // v0.8.1: every link keeps its place in the history with its status (active, expired, revoked)
  status: describeShareStatus({ expiresAt: r.expires_at, revokedAt: r.revoked_at }, Date.now()),
});

export class Shares {
  /** When «last seen» was written for each link (written at most every SHARES.seenEveryMs) */
  private seen = new Map<number, number>();

  constructor(
    private readonly db: Db,
    private readonly plans: Plans,
    private readonly audit: Audit,
    /** PUBLIC_APP_URL: the links are built with it (AP2_COMPARTIR_RUTA) */
    private readonly publicAppUrl: string | null = null,
  ) {}

  /** Every link of the account, newest first: active, expired and revoked (the history) */
  async list(userId: number): Promise<ShareInfo[]> {
    const rows = await this.db.kysely.selectFrom('shares').selectAll().where('user_id', '=', userId).orderBy('created_at', 'desc').orderBy('id', 'desc').execute();
    return rows.map((r) => info(r, this.publicAppUrl));
  }

  async create(user: Actor & { id: number }, body: unknown, ip: string): Promise<ShareInfo> {
    const checked = validateShareCreate(body, { now: Date.now(), maxTabs: TAB_LIMITS.tabs, labelMax: SHARES.labelMax, all: SHARES.allTabs });
    if (!checked.ok) throw badRequest('share-invalid', `Invalid shared link (${checked.field})`, { params: { field: checked.field } });
    const req = checked.value;
    const created = await withAccount(this.db, user.id, null, async (trx) => {
      // v0.8.1: only active links count (revoked and expired ones stay as history)
      const nowText = nowIso();
      const count = await trx
        .selectFrom('shares')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('user_id', '=', user.id)
        .where('revoked_at', 'is', null)
        .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', nowText)]))
        .executeTakeFirst();
      if (Number(count?.n ?? 0) >= SHARES.maxPerUser) throw badRequest('share-limit', 'Too many shared links', { params: { max: SHARES.maxPerUser } });
      if (!req.tabs.includes(SHARES.allTabs)) {
        const own = await trx.selectFrom('tabs').select('uid').where('user_id', '=', user.id).execute();
        const mine = new Set(own.map((t) => t.uid));
        if (!req.tabs.every((t) => mine.has(t))) throw badRequest('share-invalid', 'A tab of the link does not exist', { params: { field: 'tabs' } });
      }
      // A clash of 16 random characters is beyond unlikely, but the unique index decides
      for (let attempt = 0; attempt < 5; attempt++) {
        const token = newShareToken();
        const taken = await trx.selectFrom('shares').select('id').where('token', '=', token).executeTakeFirst();
        if (taken) continue;
        await trx
          .insertInto('shares')
          .values({ user_id: user.id, token, label: req.label ?? null, tabs: JSON.stringify(req.tabs), created_at: nowIso(), expires_at: req.expiresAt ?? null, revoked_at: null, last_seen_at: null })
          .execute();
        const row = await trx.selectFrom('shares').selectAll().where('token', '=', token).executeTakeFirstOrThrow();
        return info(row, this.publicAppUrl);
      }
      throw new Error('Could not draw a unique share token');
    });
    await this.audit.log(user, 'share-created', created.label ?? created.tabs.join(','), ip);
    return created;
  }

  /** Blocks a link at once (the views open with it stop at their next check) */
  async revoke(user: Actor & { id: number }, id: number, ip: string): Promise<ShareInfo> {
    const row = await withAccount(this.db, user.id, null, async (trx) => {
      const r = await trx.selectFrom('shares').selectAll().where('user_id', '=', user.id).where('id', '=', id).executeTakeFirst();
      if (!r) throw shareMissing();
      if (!r.revoked_at) await trx.updateTable('shares').set({ revoked_at: nowIso() }).where('id', '=', id).execute();
      return trx.selectFrom('shares').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    });
    await this.audit.log(user, 'share-revoked', row.label ?? row.token.slice(0, 4), ip);
    return info(row, this.publicAppUrl);
  }

  /** The link, if it can be used now (404 unknown, 410 revoked or expired) */
  private async valid(token: string): Promise<Row> {
    if (!SHARES.tokenPattern.test(token)) throw shareMissing();
    const r = await this.db.kysely.selectFrom('shares').selectAll().where('token', '=', token).executeTakeFirst();
    if (!r) throw shareMissing();
    if (r.revoked_at || (r.expires_at && Date.parse(r.expires_at) <= Date.now())) throw shareGone();
    return r;
  }

  private touch(r: Row): void {
    const id = Number(r.id);
    const now = Date.now();
    if (now - (this.seen.get(id) ?? 0) < SHARES.seenEveryMs) return;
    this.seen.set(id, now);
    if (this.seen.size > SHARES.maxPerUser * 100) this.seen.clear();
    void this.db.kysely
      .updateTable('shares')
      .set({ last_seen_at: new Date(now).toISOString() })
      .where('id', '=', id)
      .execute()
      .catch(() => undefined);
  }

  /** Has the plan changed since the viewer's copy? (light: the head of the owner's change log) */
  async head(token: string): Promise<ShareHeadResponse> {
    const r = await this.valid(token);
    const head = await headOf(this.db.kysely, r.user_id);
    this.touch(r);
    return { seq: head.seq, hash: head.hash, expiresAt: r.expires_at };
  }

  /** What the link shows: the plan reduced to its tabs, with their progress (read only) */
  async view(token: string): Promise<ShareViewResponse> {
    const r = await this.valid(token);
    const userId = r.user_id;
    const q = this.db.kysely;
    const c = await this.plans.compiled(q, userId);
    if (!c.plan) throw shareGone();
    const [states, tabs, head] = await Promise.all([this.plans.states(q, userId), this.plans.tabs(q, userId), headOf(q, userId)]);
    const chosen = info(r, this.publicAppUrl).tabs;
    const all = chosen.includes(SHARES.allTabs);
    const shownTabs = all ? tabs.tabs : tabs.tabs.filter((t) => chosen.includes(t.uid));
    // Every tab of the link was deleted: nothing left to show
    if (!all && !shownTabs.length) throw shareGone();
    const tabSet = new Set(shownTabs.map((t) => t.uid));
    const lines = c.doc.lines.filter((l) => !l.archived && (all || (tabs.lineTabs[l.uid] ?? []).some((t) => tabSet.has(t))));
    const plan = c.plan;
    const byKey: Record<string, NodeRecord> = {};
    for (const [key, n] of Object.entries(plan.nodes)) {
      const s = states[n.uid];
      if (s) byKey[key] = s;
    }
    const ev = evaluatePlan(plan, byKey, new Date());
    const records: Record<string, NodeRecord> = {};
    for (const [uid, s] of Object.entries(states)) records[uid] = s;
    const out = shareDocument({ document: c.doc, plan, ev, records, lanes: new Set(lines.map((l) => l.id)), seed: r.token });
    const lineTabs: Record<string, string[]> = {};
    for (const l of lines) {
      const own = (tabs.lineTabs[l.uid] ?? []).filter((t) => tabSet.has(t));
      if (own.length) lineTabs[l.uid] = own;
    }
    const nodes: ShareViewResponse['nodes'] = {};
    for (const [uid, rec] of Object.entries(out.records)) nodes[uid] = { ...rec, version: states[uid]?.version ?? 1 };
    this.touch(r);
    return {
      document: out.document,
      rev: 0,
      hash: '',
      updatedAt: nowIso(),
      nodes,
      lines: {},
      tabs: shownTabs,
      lineTabs,
      attachments: [],
      storage: { used: 0, quota: 0, warn: 0 },
      backup: null,
      issues: [],
      seq: head.seq,
      seqHash: head.hash,
      share: { label: r.label, expiresAt: r.expires_at, all, hiddenLine: out.hiddenLine },
    };
  }
}
