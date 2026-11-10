import { FILES, SERVER } from '@plan/config';
import { usernameKey } from '@plan/core/policy';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Log } from '../bootstrap.ts';

const SAFE_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const SAFE_BASE_MAX = 40;
const NAME_HASH_LENGTH = 10;

/**
 * The part of a backup file name that comes from the username. Names people choose only have
 * safe characters and are used as they are (tasks.ana.yaml); names the administrator chose freely
 * («Ana María», «ana/casa») become safe ASCII plus a short hash of the account's name, so two
 * accounts never share a file and nothing can point outside data/ (tasks.Ana_Maria-3f9c2a7b1e.yaml).
 */
export function backupNameOf(username: string): string {
  if (SAFE_NAME.test(username) && !/^\.+$/.test(username)) return username;
  const base =
    username
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^[._-]+|[._-]+$/g, '')
      .slice(0, SAFE_BASE_MAX) || 'account';
  return `${base}-${createHash('sha256').update(usernameKey(username)).digest('hex').slice(0, NAME_HASH_LENGTH)}`;
}

/**
 * Readable backup of every plan: data/tasks.<username>.yaml, rewritten a moment after each change
 * (with the latest version in the database, so several API instances writing at once still leave
 * the newest one). It is never read back automatically: the database is the source of truth.
 */
export class BackupFiles {
  private timers = new Map<number, NodeJS.Timeout>();
  /** Set at start-up: the YAML of an account and its username (null when it has no plan) */
  source: ((userId: number) => Promise<{ username: string; yaml: string } | null>) | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly log: Log,
    private readonly enabled = true,
  ) {}

  private path(username: string): string {
    return join(this.dataDir, FILES.userBackup.replace('{username}', backupNameOf(username)));
  }

  schedule(userId: number): void {
    if (!this.enabled) return;
    const prev = this.timers.get(userId);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      this.timers.delete(userId);
      void this.write(userId);
    }, SERVER.yamlBackupDebounceMs);
    t.unref();
    this.timers.set(userId, t);
  }

  async write(userId: number): Promise<void> {
    if (!this.enabled) return;
    try {
      const r = await this.source?.(userId);
      if (!r) return;
      mkdirSync(this.dataDir, { recursive: true });
      const file = this.path(r.username);
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, r.yaml, { encoding: 'utf8', mode: 0o640 });
      renameSync(tmp, file);
    } catch (e) {
      this.log.warn(`Backup file of account #${userId} not written: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** The backup of a deleted account goes to data/trash/ */
  trash(username: string): void {
    if (!this.enabled) return;
    try {
      const file = this.path(username);
      if (!existsSync(file)) return;
      const dir = join(this.dataDir, FILES.trashDir);
      mkdirSync(dir, { recursive: true });
      renameSync(file, join(dir, `${FILES.userBackup.replace('{username}', backupNameOf(username))}.${Date.now()}`));
    } catch (e) {
      this.log.warn(`Backup file of «${username}» not moved: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  rename(from: string, to: string): void {
    if (!this.enabled) return;
    try {
      const a = this.path(from);
      if (existsSync(a)) renameSync(a, this.path(to));
    } catch {
      /* The next change writes the file with the new name anyway */
    }
  }

  async flushAll(): Promise<void> {
    const pending = [...this.timers.keys()];
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const id of pending) await this.write(id);
  }
}
