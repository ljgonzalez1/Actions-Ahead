import { AUDIT_LOG } from '@plan/config';
import type { AuditEntry } from '@plan/core';
import { sql } from 'kysely';
import type { Db } from '../db/connection.ts';
import { nowIso } from '../db/util.ts';

/**
 * The rolling activity log (text only, AP2_LOG_RODANTE): who did what and when, in one table.
 *  · Each account keeps its latest `userKeep` actions (ACTIVITY_LOG_USER_MAX, 700): its own history.
 *  · The administration (the administrator, the server, attempts without an account and accounts
 *    already deleted) keeps its latest `adminKeep` (ACTIVITY_LOG_ADMIN_MAX, 1000).
 *  · The administrator sees both together, newest first: the actions of the administration and the
 *    latest `adminPerUser` of every account (ACTIVITY_LOG_ADMIN_PER_USER, 200).
 * Older entries are deleted every AUDIT_LOG.pruneEveryMs.
 */

export interface Actor {
  id: number | null;
  username: string;
}

export interface ActivityKeep {
  userKeep: number;
  adminKeep: number;
  adminPerUser: number;
}

interface Row {
  id: number | string;
  at: string;
  username: string | null;
  action: string;
  detail: string;
  ip: string | null;
}

const entryOf = (r: Row): AuditEntry => ({ id: Number(r.id), at: r.at, username: r.username, action: r.action, detail: r.detail, ip: r.ip });

export class Audit {
  constructor(
    private readonly db: Db,
    readonly keep: ActivityKeep = { userKeep: AUDIT_LOG.userKeep, adminKeep: AUDIT_LOG.adminKeep, adminPerUser: AUDIT_LOG.adminPerUser },
  ) {}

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

  /** The history of one account: its latest actions, newest first */
  async own(userId: number, limit: number = this.keep.userKeep): Promise<AuditEntry[]> {
    const rows = await this.db.kysely
      .selectFrom('audit_log')
      .select(['id', 'at', 'username', 'action', 'detail', 'ip'])
      .where('user_id', '=', userId)
      .orderBy('id', 'desc')
      .limit(Math.max(1, Math.min(limit, this.keep.userKeep)))
      .execute();
    return rows.map(entryOf);
  }

  /** The administrator's log: the administration and the latest actions of every account, together, newest first */
  async adminView(): Promise<AuditEntry[]> {
    const r = await sql<Row>`
      select id, at, username, action, detail, ip from (
        (select a.id, a.at, a.username, a.action, a.detail, a.ip
           from audit_log a left join users u on u.id = a.user_id
          where a.user_id is null or u.id is null or u.role <> 'user'
          order by a.id desc
          limit ${this.keep.adminKeep})
        union all
        (select r.id, r.at, r.username, r.action, r.detail, r.ip
           from (select a.id, a.at, a.username, a.action, a.detail, a.ip,
                        row_number() over (partition by a.user_id order by a.id desc) as rn
                   from audit_log a join users u on u.id = a.user_id
                  where u.role = 'user') r
          where r.rn <= ${this.keep.adminPerUser})
      ) merged
      order by id desc
      limit ${AUDIT_LOG.viewMax}`.execute(this.db.kysely);
    return r.rows.map(entryOf);
  }

  /** Each account keeps its latest userKeep actions; the administration its latest adminKeep */
  async prune(): Promise<number> {
    const users = await sql`
      delete from audit_log where id in (
        select id from (
          select a.id, row_number() over (partition by a.user_id order by a.id desc) as rn
            from audit_log a join users u on u.id = a.user_id
           where u.role = 'user') r
         where r.rn > ${this.keep.userKeep})`.execute(this.db.kysely);
    const admin = await sql`
      delete from audit_log where id in (
        select a.id from audit_log a left join users u on u.id = a.user_id
         where a.user_id is null or u.id is null or u.role <> 'user'
         order by a.id desc
         offset ${this.keep.adminKeep})`.execute(this.db.kysely);
    return Number(users.numAffectedRows ?? 0n) + Number(admin.numAffectedRows ?? 0n);
  }

  /** Entries of a deleted account stay (with its name), without the link to the account */
  async detach(userId: number): Promise<void> {
    await sql`update audit_log set user_id = null where user_id = ${userId}`.execute(this.db.kysely);
  }
}
