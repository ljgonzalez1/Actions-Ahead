import { AUDIT_LOG } from '@plan/config';
import type { AuditEntry } from '@plan/core';
import { sql } from 'kysely';
import type { Db } from '../db/connection.ts';
import { nowIso } from '../db/util.ts';

/**
 * Activity log (text only): who did what and when. The administrator sees the last entries of
 * every account; each user sees their own. Older entries are deleted (AUDIT_LOG.keep).
 */

export interface Actor {
  id: number | null;
  username: string;
}

export class Audit {
  constructor(private readonly db: Db) {}

  async log(who: Actor, action: string, detail: string, ip: string | null): Promise<void> {
    try {
      await this.db.kysely
        .insertInto('audit_log')
        .values({ at: nowIso(), user_id: who.id, username: who.username, action: action.slice(0, 32), detail: detail.slice(0, AUDIT_LOG.detailMax), ip })
        .execute();
    } catch {
      /* The log never stops a request */
    }
  }

  async list(limit: number = AUDIT_LOG.keep, userId?: number): Promise<AuditEntry[]> {
    let q = this.db.kysely.selectFrom('audit_log').selectAll().orderBy('id', 'desc').limit(Math.min(limit, AUDIT_LOG.keep));
    if (userId !== undefined) q = q.where('user_id', '=', userId);
    const rows = await q.execute();
    return rows.map((r) => ({ id: Number(r.id), at: r.at, username: r.username, action: r.action, detail: r.detail, ip: r.ip }));
  }

  /** Keeps the last AUDIT_LOG.keep entries */
  async prune(): Promise<number> {
    const edge = await this.db.kysely.selectFrom('audit_log').select('id').orderBy('id', 'desc').offset(AUDIT_LOG.keep).limit(1).executeTakeFirst();
    if (!edge) return 0;
    const r = await this.db.kysely.deleteFrom('audit_log').where('id', '<=', Number(edge.id)).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0n);
  }

  /** Entries of a deleted account stay (with its name), without the link to the account */
  async detach(userId: number): Promise<void> {
    await sql`update audit_log set user_id = null where user_id = ${userId}`.execute(this.db.kysely);
  }
}
