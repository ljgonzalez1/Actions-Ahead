import { OFFLINE_SYNC } from '@plan/config';
import { newOpId } from '../ops.ts';
import { vault } from './vault.ts';

/**
 * One sender per account and plan across the tabs of a profile (AP2_OFFLINE_SINCRONIZAR): with the
 * Web Locks API when the browser has it (a lock dies with its tab), otherwise a lease in
 * IndexedDB renewed while the sender works (an abandoned lease expires). The server's idempotency
 * (the same identifier is never applied twice) protects even if two senders ever overlap.
 */

export interface LockManagerLike {
  request<T>(name: string, options: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<T>): Promise<T>;
}

/** This tab, for the leases */
const TAB_ID = newOpId();

export type Locked<T> = { acquired: true; value: T } | { acquired: false };

function webLocks(): LockManagerLike | null {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManagerLike }) : null;
  return nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : null;
}

/** Runs `fn` if no other tab is sending for this scope; otherwise returns at once */
export async function withScopeLock<T>(scope: string, fn: () => Promise<T>, opts: { locks?: LockManagerLike | null; now?: () => number; owner?: string } = {}): Promise<Locked<T>> {
  const name = `${OFFLINE_SYNC.lockPrefix}${scope}`;
  const locks = opts.locks === undefined ? webLocks() : opts.locks;
  if (locks) return locks.request(name, { ifAvailable: true }, async (lock) => (lock ? { acquired: true as const, value: await fn() } : { acquired: false as const }));
  const now = opts.now ?? Date.now;
  const owner = opts.owner ?? TAB_ID;
  const v = await vault();
  if (!(await v.lease(name, owner, OFFLINE_SYNC.leaseMs, now()).catch(() => false))) return { acquired: false };
  const renew = setInterval(() => void v.lease(name, owner, OFFLINE_SYNC.leaseMs, now()).catch(() => undefined), OFFLINE_SYNC.leaseRenewMs);
  try {
    return { acquired: true, value: await fn() };
  } finally {
    clearInterval(renew);
    await v.release(name, owner).catch(() => undefined);
  }
}
