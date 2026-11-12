import type { CompiledPlan } from '@plan/core';
import type { Messages } from '@plan/i18n';
import type { QueueEntry } from '../../app/offline/vault.ts';

/**
 * Texts of the pending changes (the panel, the copy and the draft file): what each one does, in
 * the person's language, from the cached plan.
 */

type OfflineMessages = Messages['areas']['offline'];

/** The title of the step a command changes (or «a step that no longer exists») */
export function stepTitle(plan: CompiledPlan | null, uid: string, m: OfflineMessages): string {
  const key = plan?.uidToId[uid];
  return (key && plan?.nodes[key]?.title) || m.panel.unknownStep;
}

/** «Edit «Buy paint»», «Mark «Paint» as done»… */
export function describeEntry(e: QueueEntry, plan: CompiledPlan | null, m: OfflineMessages): string {
  const cmd = e.command;
  if (cmd.kind === 'edit') return m.panel.edit({ title: e.targets.map((u) => stepTitle(plan, u, m)).join(', ') });
  // The v0.8.1 intents without a sentence of their own (start, cancel, money…) are described as an edit of the step
  const sentences: Partial<Record<string, (p: { title: string }) => string>> = m.panel.intent;
  const describe = sentences[cmd.intent.type] ?? m.panel.edit;
  return describe({ title: stepTitle(plan, cmd.intent.nodeId, m) });
}

/** A value of a field, short and readable */
export function shortValue(v: unknown, empty: string): string {
  if (v === null || v === undefined || v === '') return empty;
  if (typeof v === 'string') return v.length > 160 ? `${v.slice(0, 157)}…` : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    const s = JSON.stringify(v);
    return s.length > 160 ? `${s.slice(0, 157)}…` : s;
  } catch {
    return empty;
  }
}

/** The field name of a key «<uid>.<field>» */
export const fieldOf = (key: string): string => key.slice(key.indexOf('.') + 1);

/** The pending changes as plain text (to copy them somewhere else as drafts) */
export function queueAsText(entries: readonly QueueEntry[], plan: CompiledPlan | null, m: OfflineMessages, when: (iso: string) => string): string {
  const lines: string[] = [m.panel.title, ''];
  for (const e of entries) {
    lines.push(`• ${describeEntry(e, plan, m)} — ${m.panel.status[e.status]} — ${m.panel.savedAt({ when: when(e.createdAt) })}`);
    const local = e.command.kind === 'edit' ? Object.fromEntries(e.command.ops.flatMap((op) => (op.op === 'step.update' ? Object.entries(op.set).map(([k, v]) => [`${op.uid}.${k}`, v]) : []))) : {};
    for (const [k, v] of Object.entries(local)) lines.push(`    ${fieldOf(k)}: ${shortValue(e.before[k], m.panel.empty_value)} → ${shortValue(v, m.panel.empty_value)}`);
  }
  return lines.join('\n');
}

/** The pending changes as a JSON draft file (everything needed to apply them by hand later) */
export function queueAsDraft(entries: readonly QueueEntry[]): string {
  return `${JSON.stringify({ kind: 'action-plan-offline-drafts', version: 1, exportedAt: new Date().toISOString(), changes: entries.map((e) => ({ id: e.opId, order: e.order, status: e.status, createdAt: e.createdAt, baseRev: e.baseRev, command: e.command, before: e.before, conflict: e.conflict, review: e.review })) }, null, 2)}\n`;
}
