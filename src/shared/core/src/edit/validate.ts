import { GROUP_LIMITS, PLAN_LIMITS, UID_PATTERN } from '@plan/config';
import type { IssueParams } from '../issues.ts';
import { EDIT_OPS, type EditOp, type EditOpName } from './ops.ts';

/**
 * Shape check of a batch of edit operations received from the network. Values inside the fields
 * are checked later by the loader; here only the structure (and the identifiers) are checked.
 */

export type EditCheck = { ok: true; ops: EditOp[] } | { ok: false; params: IssueParams };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isUid = (v: unknown): v is string => typeof v === 'string' && UID_PATTERN.test(v);
const optionalUid = (v: unknown): boolean => v === undefined || isUid(v);
const optionalBool = (v: unknown): boolean => v === undefined || typeof v === 'boolean';
const optionalInt = (v: unknown): boolean => v === undefined || (typeof v === 'number' && Number.isInteger(v) && v >= 0);

export function checkEditOps(input: unknown): EditCheck {
  if (!Array.isArray(input) || !input.length || input.length > PLAN_LIMITS.opsPerRequest) return { ok: false, params: { field: 'ops', max: PLAN_LIMITS.opsPerRequest } };
  const ops: EditOp[] = [];
  for (let i = 0; i < input.length; i++) {
    const raw: unknown = input[i];
    const bad = (field: string): EditCheck => ({ ok: false, params: { op: i + 1, field } });
    if (!isObject(raw)) return bad('op');
    const name = raw['op'];
    if (typeof name !== 'string' || !EDIT_OPS.includes(name as EditOpName)) return bad('op');
    switch (name as EditOpName) {
      case 'plan.update':
        if (!isObject(raw['set'])) return bad('set');
        break;
      case 'timeline.replace':
        if (!Array.isArray(raw['items']) || raw['items'].length > PLAN_LIMITS.timeline || !raw['items'].every(isObject)) return bad('items');
        break;
      case 'line.create':
        if (!optionalUid(raw['uid'])) return bad('uid');
        if (!isObject(raw['line'])) return bad('line');
        if (!optionalInt(raw['position'])) return bad('position');
        break;
      case 'line.update':
        if (!isUid(raw['uid'])) return bad('uid');
        if (!isObject(raw['set'])) return bad('set');
        break;
      case 'line.delete':
        if (!isUid(raw['uid'])) return bad('uid');
        if (raw['steps'] !== 'delete' && raw['steps'] !== 'move') return bad('steps');
        if (raw['steps'] === 'move' && !isUid(raw['target'])) return bad('target');
        if (!optionalBool(raw['detach'])) return bad('detach');
        break;
      case 'line.reorder':
        if (!Array.isArray(raw['order']) || raw['order'].length > PLAN_LIMITS.lines || !raw['order'].every(isUid)) return bad('order');
        break;
      case 'group.create':
        if (!optionalUid(raw['uid'])) return bad('uid');
        if (!isUid(raw['line'])) return bad('line');
        if (!isObject(raw['group']) || typeof (raw['group'] as Record<string, unknown>)['name'] !== 'string') return bad('group');
        if ((raw['group'] as Record<string, unknown>)['parent'] !== undefined && (raw['group'] as Record<string, unknown>)['parent'] !== null && !isUid((raw['group'] as Record<string, unknown>)['parent'])) return bad('parent');
        break;
      case 'group.update':
        if (!isUid(raw['uid'])) return bad('uid');
        if (!isObject(raw['set'])) return bad('set');
        break;
      case 'group.move':
        if (!isUid(raw['uid'])) return bad('uid');
        if (!isUid(raw['line'])) return bad('line');
        if (raw['parent'] !== undefined && raw['parent'] !== null && !isUid(raw['parent'])) return bad('parent');
        if (!optionalInt(raw['order'])) return bad('order');
        break;
      case 'group.delete':
        if (!isUid(raw['uid'])) return bad('uid');
        break;
      case 'group.reorder':
        if (!isUid(raw['line'])) return bad('line');
        if (raw['parent'] !== undefined && raw['parent'] !== null && !isUid(raw['parent'])) return bad('parent');
        if (!Array.isArray(raw['order']) || raw['order'].length > PLAN_LIMITS.steps || !raw['order'].every(isUid)) return bad('order');
        break;
      case 'step.create':
        if (!optionalUid(raw['uid'])) return bad('uid');
        if (!isUid(raw['line'])) return bad('line');
        if (!isObject(raw['step'])) return bad('step');
        break;
      case 'step.update':
        if (!isUid(raw['uid'])) return bad('uid');
        if (!isObject(raw['set'])) return bad('set');
        break;
      case 'step.move':
        if (!isUid(raw['uid'])) return bad('uid');
        if (!isUid(raw['line'])) return bad('line');
        if (raw['group'] !== undefined && raw['group'] !== null && !isUid(raw['group'])) return bad('group');
        if (!optionalInt(raw['order'])) return bad('order');
        break;
      case 'step.delete':
        if (!isUid(raw['uid'])) return bad('uid');
        if (!optionalBool(raw['detach'])) return bad('detach');
        break;
      case 'group.create':
        if (!optionalUid(raw['uid'])) return bad('uid');
        if (!isObject(raw['group'])) return bad('group');
        break;
      case 'group.update':
        if (!isUid(raw['uid'])) return bad('uid');
        if (!isObject(raw['set'])) return bad('set');
        break;
      case 'group.reorder':
        if (raw['parent'] !== null && !isUid(raw['parent'])) return bad('parent');
        if (!Array.isArray(raw['order']) || raw['order'].length > GROUP_LIMITS.groups || !raw['order'].every(isUid)) return bad('order');
        break;
      case 'group.delete':
        if (!isUid(raw['uid'])) return bad('uid');
        break;
    }
    ops.push(raw as unknown as EditOp);
  }
  return { ok: true, ops };
}
