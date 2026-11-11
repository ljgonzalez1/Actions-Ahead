import type { EditOp } from '../edit/ops.ts';
import type { Intent } from '../engine/actions.ts';

/**
 * Commands that can be made without a connection (AP2_OFFLINE_COLA) and what they touch.
 *
 * Supported offline (the cached plan is enough to check them with the same engine as the server):
 *  · edit: changing the fields of an existing step (`step.update`, the key excepted);
 *  · progress: every intent of a step (check, uncheck, toggle, choose, value, accept a failure,
 *    tick a checklist item).
 * Everything else needs the server: creating, moving or deleting steps and lines, renaming keys,
 * tabs, files, YAML uploads, shared links, notes, account and administration.
 */

export type OfflineCommand = { kind: 'edit'; ops: EditOp[] } | { kind: 'intent'; intent: Intent; version: number };

/** Why a change cannot be queued offline (it needs the connection) */
export type OfflineRefusal = 'empty' | 'operation' | 'key-rename';

/** Whether a batch of edit operations can be queued offline */
export function offlineEditSupport(ops: readonly EditOp[]): { ok: true } | { ok: false; reason: OfflineRefusal } {
  if (!ops.length) return { ok: false, reason: 'empty' };
  for (const op of ops) {
    if (op.op !== 'step.update') return { ok: false, reason: 'operation' };
    // A new key changes the references of other steps: the server must see the current plan
    if ('id' in op.set) return { ok: false, reason: 'key-rename' };
  }
  return { ok: true };
}

/** Uids of the steps a command changes (the local marks and the conflict checks use them) */
export function commandTargets(cmd: OfflineCommand): string[] {
  if (cmd.kind === 'intent') return [cmd.intent.nodeId];
  const out: string[] = [];
  for (const op of cmd.ops) if ('uid' in op && typeof op.uid === 'string' && !out.includes(op.uid)) out.push(op.uid);
  return out;
}

/**
 * Uids an edit refers to — the same rule the API uses to merge an edit with edits made elsewhere
 * when they do not meet (backend/src/services/plans.ts: touchedBy; a test keeps both equal).
 */
export function touchedByEdit(ops: readonly EditOp[]): Set<string> {
  const out = new Set<string>();
  for (const op of ops) {
    switch (op.op) {
      case 'plan.update':
      case 'timeline.replace':
        out.add('plan');
        break;
      case 'line.reorder':
        out.add('order');
        break;
      case 'line.create':
        if (op.uid) out.add(op.uid);
        out.add('order');
        break;
      case 'line.update':
        out.add(op.uid);
        break;
      case 'line.delete':
        out.add(op.uid);
        if (op.target) out.add(op.target);
        out.add('order');
        break;
      case 'step.create':
        if (op.uid) out.add(op.uid);
        out.add(op.line);
        break;
      case 'step.update':
      case 'step.delete':
        out.add(op.uid);
        break;
      case 'step.move':
        out.add(op.uid);
        out.add(op.line);
        break;
    }
  }
  if (ops.some((o) => o.op === 'step.delete' || o.op === 'line.delete' || ((o.op === 'step.update' || o.op === 'line.update') && 'id' in o.set))) out.add('plan');
  return out;
}
