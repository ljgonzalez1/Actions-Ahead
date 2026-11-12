import type { ShareInfo, ShareStatus } from '@plan/core';

/**
 * The history of shared links (v0.8.1 request: «Conservar y listar los enlaces compartidos activos,
 * caducados y revocados. Permitir copiar y revocar desde la lista, conservando el historial»). The
 * server computes each link's status; an older answer without it is classified here the same way
 * (revoked first, then expired by its instant). Nothing is ever removed from the history.
 */

export type ShareFilter = 'all' | ShareStatus;
export const SHARE_FILTERS: readonly ShareFilter[] = ['all', 'active', 'expired', 'revoked'];

export function shareStatusOf(share: ShareInfo, nowMs: number): ShareStatus {
  if (share.status === 'active' || share.status === 'expired' || share.status === 'revoked') {
    // A link the server called active may have expired since the list was read
    if (share.status === 'active' && share.expiresAt && Date.parse(share.expiresAt) <= nowMs) return 'expired';
    return share.status;
  }
  if (share.revokedAt) return 'revoked';
  if (share.expiresAt && Date.parse(share.expiresAt) <= nowMs) return 'expired';
  return 'active';
}

export function countShares(list: readonly ShareInfo[], nowMs: number): Record<ShareFilter, number> {
  const out: Record<ShareFilter, number> = { all: list.length, active: 0, expired: 0, revoked: 0 };
  for (const s of list) out[shareStatusOf(s, nowMs)]++;
  return out;
}

/** The links of a filter, newest first (the order of the history) */
export function filterShares(list: readonly ShareInfo[], filter: ShareFilter, nowMs: number): ShareInfo[] {
  const shown = filter === 'all' ? [...list] : list.filter((s) => shareStatusOf(s, nowMs) === filter);
  return shown.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id - a.id);
}

/** A link revoked from the list: it stays in the history with its new state (never removed) */
export function replaceShare(list: readonly ShareInfo[], updated: ShareInfo): ShareInfo[] {
  return list.some((s) => s.id === updated.id) ? list.map((s) => (s.id === updated.id ? updated : s)) : [updated, ...list];
}
