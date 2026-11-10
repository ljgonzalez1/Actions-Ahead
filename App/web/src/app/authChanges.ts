let pending: Promise<unknown> = Promise.resolve();
const COOKIE_LOCK = 'action-plan-auth-cookie';

/** A response can set or clear the same cookie. Wait for the previous response before starting. */
export function runAuthChange<T>(change: () => Promise<T>): Promise<T> {
  const run = () => typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(COOKIE_LOCK, change) : change();
  const job = pending.then(run);
  pending = job.catch(() => undefined);
  return job;
}
