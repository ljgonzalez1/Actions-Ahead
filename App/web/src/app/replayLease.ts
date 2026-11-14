/** Cross-tab fallback when the Web Locks API is absent. The lease is stored in IndexedDB. */
export interface ReplayLease { token: string; until: number }
export const REPLAY_LEASE_MS = 120_000;
export const REPLAY_RENEW_MS = 15_000;
/** Only a single lease holder may replay for a given account. All checks occur under one IDB transaction. */
export function claimLease(previous: ReplayLease | null, token: string, now: number): ReplayLease | null {
  if (!token || !Number.isSafeInteger(now) || now < 0) return null;
  if (previous && (previous.until > now || !Number.isSafeInteger(previous.until))) return null;
  return { token, until: now + REPLAY_LEASE_MS };
}
export function renewLease(previous: ReplayLease | null, token: string, now: number): ReplayLease | null {
  if (!previous || previous.token !== token || !Number.isSafeInteger(now) || now >= previous.until || now < 0) return null;
  return { token, until: now + REPLAY_LEASE_MS };
}
export function leaseOwned(previous: ReplayLease | null, token: string, now: number): boolean {
  return !!previous && previous.token === token && Number.isSafeInteger(now) && now < previous.until;
}
