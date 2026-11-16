import type { AttachmentKind, AttachmentOwnerKind } from '@plan/config';
import type { EditOp } from '../edit/ops.ts';
import type { Intent } from '../engine/actions.ts';

/**
 * Commands that can be made without a connection (REQ_OFFLINE_QUEUE) and what they touch.
 *
 * Supported offline (the cached plan is enough to check them with the same engine as the server):
 *  · edit: changing the fields of an existing step (`step.update`, the key excepted);
 *  · progress: every intent of a step (check, uncheck, toggle, choose, value, accept a failure,
 *    tick a checklist item);
 *  · upload: adding a file (a photo or a document) to an existing step or line; the file waits on
 *    the device until it is sent, and the server checks it as any upload (kind, size, room).
 * Everything else needs the server: creating, moving or deleting steps and lines, renaming keys,
 * tabs, deleting files, YAML uploads, shared links, notes, account and administration.
 */

/** A file added offline to a step or a line: kept on the device (the file itself) until it is sent */
export interface OfflineUpload {
  kind: 'upload';
  ownerKind: AttachmentOwnerKind;
  /** Uid of the step or line */
  owner: string;
  /** Name of the file as it is sent (a photo already made smaller: «.webp») */
  name: string;
  fileKind: AttachmentKind;
  size: number;
  file: Blob;
}

export type OfflineCommand = { kind: 'edit'; ops: EditOp[] } | { kind: 'intent'; intent: Intent; version: number } | OfflineUpload;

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
  if (cmd.kind === 'upload') return [cmd.owner];
  const out: string[] = [];
  for (const op of cmd.ops) if ('uid' in op && typeof op.uid === 'string' && !out.includes(op.uid)) out.push(op.uid);
  return out;
}

/**
 * Uids an edit refers to — the rule the API uses (backend/src/services/plans.ts: touchedBy is this
 * function) to merge an edit with edits made elsewhere when they do not meet.
 *
 * Groups (REQ_SUBGOAL_MODEL): steps and sub-groups name their group by key, so every change of the
 * tree of groups (creating, moving, reordering, renaming the key, deleting) and every change of
 * which group a step belongs to touches «groups»: two of them made on different devices never merge
 * silently (one would name a group the other moved, renamed or deleted). A new key, or a deletion
 * that moves the steps of a group to its parent, also touches «plan», as for steps and lines.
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
        if (op.step.group !== undefined && op.step.group !== null) out.add('groups');
        break;
      case 'step.update':
        out.add(op.uid);
        if ('group' in op.set) out.add('groups');
        break;
      case 'step.delete':
        out.add(op.uid);
        break;
      case 'step.move':
        out.add(op.uid);
        out.add(op.line);
        break;
      case 'group.create':
        if (op.uid) out.add(op.uid);
        out.add('groups');
        break;
      case 'group.update':
        out.add(op.uid);
        if ('id' in op.set || 'parent' in op.set || 'order' in op.set) out.add('groups');
        break;
      case 'group.reorder':
        out.add('groups');
        break;
      case 'group.delete':
        out.add(op.uid);
        out.add('groups');
        break;
    }
  }
  if (ops.some((o) => o.op === 'step.delete' || o.op === 'line.delete' || o.op === 'group.delete' || ((o.op === 'step.update' || o.op === 'line.update' || o.op === 'group.update') && 'id' in o.set))) out.add('plan');
  return out;
}
