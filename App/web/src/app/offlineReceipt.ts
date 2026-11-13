import type { Head, OpInfo } from '@plan/core';

type CommittedHead = Head & { rev?: number };
export type OfflineReceiptDecision =
  | { kind: 'send' | 'wait' | 'abandon' | 'review' }
  | { kind: 'confirm'; head: CommittedHead };

export function newerHead(value: unknown, base: Head): value is CommittedHead {
  if (!value || typeof value !== 'object') return false;
  const head = value as Partial<CommittedHead>;
  return Number.isSafeInteger(head.seq) && head.seq! > base.seq && typeof head.hash === 'string' && /^[a-f0-9]{64}$/.test(head.hash) &&
    (head.rev === undefined || Number.isSafeInteger(head.rev) && head.rev >= 0);
}

/** Receipts can be inspected after the replay deadline. Sending a mutation still requires eligibility. */
export function decideOfflineReceipt(receipt: OpInfo | undefined, base: Head, eligible: boolean, waitMs: number, edit: boolean): OfflineReceiptDecision {
  if (!receipt) return { kind: eligible ? 'send' : 'review' };
  const fresh = typeof receipt.ageMs === 'number' && receipt.ageMs >= 0 && receipt.ageMs < waitMs;
  if (receipt.status === 'running') return { kind: eligible && fresh ? 'wait' : 'abandon' };
  if (receipt.status !== 'done' && receipt.status !== 'applied') return { kind: 'review' };
  if (newerHead(receipt.committedHead, base)) return { kind: 'confirm', head: receipt.committedHead };
  if (receipt.status === 'applied') return { kind: fresh ? 'wait' : 'review' };
  const result = receipt.result;
  if (!newerHead(result, base)) return { kind: 'review' };
  if (edit ? result.rev === undefined : !('records' in result) || !result.records || typeof result.records !== 'object' || !Object.keys(result.records).length)
    return { kind: 'review' };
  return { kind: 'confirm', head: result };
}
