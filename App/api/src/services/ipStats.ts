import { IP_STATS } from '@plan/config';
import type { IpRow } from '@plan/core';
import { sql } from 'kysely';
import type { Log } from '../bootstrap.ts';
import type { Db } from '../db/connection.ts';
import { nowIso } from '../db/util.ts';

/**
 * Requests per IP address and the accounts signed in from each one. Every API instance counts in
 * memory and adds its counts to the database every few seconds (the sums are atomic, so several
 * instances can do it at once).
 */

interface Pending {
  requests: number;
  first: string;
  last: string;
  users: Map<number, string>;
}

export class IpStats {
  private pending = new Map<string, Pending>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Db,
    private readonly log: Log,
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.flush(), IP_STATS.flushEveryMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  hit(ip: string, userId: number | null): void {
    const key = ip.slice(0, 64);
    const now = nowIso();
    let p = this.pending.get(key);
    if (!p) {
      p = { requests: 0, first: now, last: now, users: new Map() };
      this.pending.set(key, p);
    }
    p.requests++;
    p.last = now;
    if (userId !== null && p.users.size < IP_STATS.usersPerIp) p.users.set(userId, now);
    if (this.pending.size >= IP_STATS.memoryMax) void this.flush();
  }

  async flush(): Promise<void> {
    if (!this.pending.size) return;
    const batch = this.pending;
    this.pending = new Map();
    try {
      for (const [ip, p] of batch) {
        if (this.db.dialect === 'postgres') {
          await sql`insert into ip_stats (ip, requests, first_seen, last_seen) values (${ip}, ${p.requests}, ${p.first}, ${p.last})
            on conflict (ip) do update set requests = ip_stats.requests + excluded.requests, last_seen = excluded.last_seen`.execute(this.db.kysely);
          for (const [uid, at] of p.users)
            await sql`insert into ip_users (ip, user_id, last_seen) values (${ip}, ${uid}, ${at}) on conflict (ip, user_id) do update set last_seen = excluded.last_seen`.execute(this.db.kysely);
        } else {
          await sql`insert into ip_stats (ip, requests, first_seen, last_seen) values (${ip}, ${p.requests}, ${p.first}, ${p.last})
            on duplicate key update requests = requests + values(requests), last_seen = values(last_seen)`.execute(this.db.kysely);
          for (const [uid, at] of p.users) await sql`insert into ip_users (ip, user_id, last_seen) values (${ip}, ${uid}, ${at}) on duplicate key update last_seen = values(last_seen)`.execute(this.db.kysely);
        }
      }
    } catch (e) {
      this.log.warn(`IP statistics not saved: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async list(): Promise<IpRow[]> {
    const rows = await this.db.kysely.selectFrom('ip_stats').selectAll().orderBy('last_seen', 'desc').limit(IP_STATS.listMax).execute();
    const links = await this.db.kysely
      .selectFrom('ip_users')
      .innerJoin('users', 'users.id', 'ip_users.user_id')
      .select(['ip_users.ip', 'users.username'])
      .where(
        'ip_users.ip',
        'in',
        rows.length ? rows.map((r) => r.ip) : [''],
      )
      .execute();
    const byIp = new Map<string, string[]>();
    for (const l of links) byIp.set(l.ip, [...(byIp.get(l.ip) ?? []), l.username]);
    return rows.map((r) => ({ ip: r.ip, requests: Number(r.requests), firstSeen: r.first_seen, lastSeen: r.last_seen, users: byIp.get(r.ip) ?? [] }));
  }
}
