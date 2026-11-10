import type { CompiledPlan, Evaluation, NodeEval, NodeKind, PlanNode } from '@plan/core';
import { formatReq } from '@plan/core';
import { t } from '../i18n/index.ts';
import { relDays, short, untilShort } from './format.ts';
import type { IconName } from './icons.ts';

/** Texts and presentation rules shared by the diagram, the lists, the calendar and the sheet */

export function kindIcon(kind: NodeKind): IconName {
  switch (kind) {
    case 'wait':
      return 'hourglass';
    case 'decision':
      return 'callSplit';
    case 'doc':
      return 'description';
    case 'cloud':
      return 'cloud';
    case 'milestone':
    case 'start':
      return 'flag';
    case 'junction':
      return 'merge';
    case 'note':
      return 'note';
    default:
      return 'radio';
  }
}

export function statusIcon(kind: NodeKind, ne: NodeEval): IconName {
  switch (ne.status) {
    case 'done':
      return 'checkCircle';
    case 'failed':
      return 'dangerous';
    case 'blocked':
      return 'error';
    case 'cancelled':
      return 'cancel';
    case 'excluded':
      return 'block';
    case 'info':
      return 'note';
    case 'locked':
      return 'lock';
    default:
      return kindIcon(kind);
  }
}

export type Tone = 'neutral' | 'warn' | 'danger' | 'ok';

export interface ChipInfo {
  text: string;
  tone: Tone;
}

const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString();
/** A date-only value is written as «YYYY-MM-DD» (10 characters) */
const DATE_ONLY_LENGTH = 10;
/** Words of an input label shown in a chip */
const LABEL_WORDS = 2;
const SHOWN_NAMES = 2;

/** Title of a step by key */
export const titleOf = (plan: CompiledPlan, id: string): string => plan.nodes[id]?.title ?? id;

/** «blocked_if» as text with titles */
export function conditionText(plan: CompiledPlan, node: PlanNode): string {
  return formatReq(node.blockIf, (x) => `«${titleOf(plan, x)}»`);
}

/** Main chip (dates, choice, risk) of a station */
export function stationChip(plan: CompiledPlan, node: PlanNode, ne: NodeEval, now: Date): ChipInfo | null {
  const m = t().chips;
  const tm = ne.timing;
  const parts: ChipInfo[] = [];
  if (ne.impossible) parts.push({ text: m.impossible, tone: 'danger' });
  if (ne.status === 'failed') {
    parts.push({ text: ne.failedBy === 'upstream' ? m.failedUpstream : ne.failedBy === 'downstream' ? m.failedDownstream : m.failed, tone: 'danger' });
  } else if (node.kind === 'decision') {
    if (ne.confirmedOptions?.length) parts.push({ text: m.chosen({ option: ne.confirmedOptions.join(', ') }), tone: 'ok' });
    else if (ne.status === 'available') parts.push({ text: m.choose, tone: 'warn' });
  }
  if (!ne.done && ne.status !== 'excluded' && ne.status !== 'cancelled' && ne.status !== 'failed') {
    if (tm.late && tm.failAt) parts.push({ text: m.failsIn({ when: untilShort(tm.failAt, now) }), tone: 'danger' });
    if (node.input && ne.needsInput && ne.status === 'available') parts.push({ text: m.missing({ label: node.input.label }), tone: 'warn' });
    if (tm.overdue && tm.due) parts.push({ text: m.overdue({ date: short(tm.due) }), tone: 'warn' });
    else if (tm.due && tm.hard && !sameDay(tm.due.date, tm.hard.date)) parts.push({ text: m.dueAndDeadline({ due: short(tm.due), deadline: short(tm.hard) }), tone: tm.upcoming ? 'warn' : 'neutral' });
    else if (tm.hard) parts.push({ text: m.deadline({ date: short(tm.hard) }), tone: tm.upcoming ? 'warn' : 'neutral' });
    else if (tm.due) parts.push({ text: m.due({ date: short(tm.due) }), tone: tm.upcoming ? 'warn' : 'neutral' });
    if (tm.autoAt) parts.push({ text: m.auto({ date: short(tm.autoAt) }), tone: 'neutral' });
    if (tm.scheduled && !tm.due && !tm.hard) {
      const range = tm.scheduledEnd && !sameDay(tm.scheduled.date, tm.scheduledEnd.date) ? `${short(tm.scheduled)}–${short(tm.scheduledEnd)}` : short(tm.scheduled);
      parts.push({ text: range, tone: tm.upcoming ? 'warn' : 'neutral' });
    }
    if (tm.notBefore && tm.notYet) parts.push({ text: m.from({ date: short(tm.notBefore) }), tone: 'neutral' });
    if (tm.expectFrom && tm.expectTo) parts.push({ text: m.expected({ from: short(tm.expectFrom), to: short(tm.expectTo) }), tone: 'neutral' });
  }
  if (ne.risk) parts.push({ text: m.risk, tone: 'warn' });
  if (node.input && ne.record.value && node.kind !== 'decision') {
    const v = ne.record.value;
    const d = new Date(v.length <= DATE_ONLY_LENGTH ? `${v}T12:00` : v);
    const label = node.input.label.split(' ').slice(0, LABEL_WORDS).join(' ');
    parts.push({ text: m.value({ label, value: Number.isNaN(d.getTime()) ? v : short({ date: d, dateOnly: v.length <= DATE_ONLY_LENGTH }) }), tone: 'ok' });
  }
  if (ne.done && tm.validUntil) parts.push(tm.validityExpired ? { text: m.validityExpired({ date: short(tm.validUntil) }), tone: 'danger' } : { text: m.validUntil({ date: short(tm.validUntil) }), tone: 'neutral' });
  const loop = plan.loops.find((l) => l.head === node.id);
  if (loop && ne.record.iteration > 0) parts.push({ text: m.attempt({ n: ne.record.iteration + 1 }), tone: 'warn' });
  const first = parts[0];
  if (!first) return null;
  return { text: parts.map((p) => p.text).join(' · '), tone: parts.find((p) => p.tone === 'danger')?.tone ?? parts.find((p) => p.tone === 'warn')?.tone ?? first.tone };
}

/** Readable status line (step lists and screen readers) */
export function statusLine(plan: CompiledPlan, node: PlanNode, ne: NodeEval, ev: Evaluation): string {
  const m = t().statusText;
  const names = (ids: readonly string[]) => ids.map((id) => titleOf(plan, id));
  switch (ne.status) {
    case 'done':
      if (node.kind === 'decision' && ne.confirmedOptions?.length) return m.chosen({ option: ne.confirmedOptions.join(', ') });
      return node.auto ? m.autoDone : m.done;
    case 'excluded':
      return ne.excludedBy === 'cancel' ? m.excludedCancel : ne.excludedBy === 'prune' ? m.excludedPrune : m.excludedRoute;
    case 'cancelled':
      return m.cancelled;
    case 'failed':
      if (ne.failedBy === 'upstream') return m.failedUpstream({ steps: names(ne.failRoots).join(', ') || m.someStep });
      if (ne.failedBy === 'downstream') return m.failedDownstream;
      if (ne.failedBy === 'deadline') return m.failedDeadline({ date: ne.timing.hard ? short(ne.timing.hard) : '' });
      return m.failedLate;
    case 'blocked':
      return ne.blockReason?.kind === 'condition' ? m.blockedCondition({ expr: conditionText(plan, node) }) : m.blocked({ reason: ne.blockReason?.kind === 'manual' ? ne.blockReason.text : '' });
    case 'info':
      return m.note;
    case 'available': {
      const tm = ne.timing;
      const bits: string[] = [];
      if (node.kind === 'decision') bits.push(m.chooseOption);
      else if (node.auto) bits.push(m.autoStep);
      else bits.push(m.availableNow);
      if (tm.late && tm.failAt) bits.push(m.lateCheckBefore({ date: short({ date: tm.failAt, dateOnly: false }) }));
      if (tm.hard) bits.push(m.deadlineRel({ date: short(tm.hard), rel: relDays(tm.hard, ev.now) }));
      else if (tm.due) bits.push(tm.overdue ? m.overdueSince({ date: short(tm.due) }) : m.dueRel({ date: short(tm.due), rel: relDays(tm.due, ev.now) }));
      if (tm.notBefore && tm.notYet) bits.push(m.from({ date: short(tm.notBefore) }));
      if (ne.softWaitingOn.length) bits.push(m.suggestedAfter({ steps: names(ne.softWaitingOn).join(', ') }));
      return bits.join(' · ');
    }
    default: {
      const waiting = names(ne.waitingOn);
      if (ne.timing.notYet && ne.timing.notBefore) return m.availableFrom({ date: short(ne.timing.notBefore) });
      if (!waiting.length) return m.waiting;
      return m.requires({ steps: waiting.slice(0, SHOWN_NAMES).join(', '), more: Math.max(0, waiting.length - SHOWN_NAMES) });
    }
  }
}

/** Complete accessible label of a station */
export function ariaFor(plan: CompiledPlan, node: PlanNode, ne: NodeEval, ev: Evaluation): string {
  const msg = t();
  const lane = plan.lanes.find((l) => l.id === node.lane);
  const chip = stationChip(plan, node, ne, ev.now);
  return [
    node.title,
    lane && !lane.synthetic ? msg.stepAria.line({ name: lane.name }) : '',
    msg.status[ne.status],
    statusLine(plan, node, ne, ev),
    chip?.text ?? '',
    ne.timing.upcoming ? msg.stepAria.upcoming : '',
    ne.roadblock ? msg.stepAria.roadblock : '',
    ev.suggested === node.id ? msg.stepAria.suggested : '',
  ]
    .filter(Boolean)
    .join('. ');
}
