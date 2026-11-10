import { ALL_DAY_NOTIFY_HOUR, HOUR_MS, NOTIFY_OFFSETS_HOURS } from '@plan/config';
import { toISODate, type ResolvedDate } from '../dates.ts';
import { instantAt, wallAt, wallDate } from '../timeZone.ts';
import type { Evaluation } from '../engine/evaluate.ts';
import type { CompiledPlan } from '../model.ts';

/**
 * Reminders of what is coming: NOTIFY_OFFSETS_HOURS before every date that matters (the date of
 * a step, its soft deadline, its hard deadline and the moment it would fail). The server uses
 * them for push notifications and the browser for local reminders when there is no push.
 *
 * Reminders are data (field, offset, dates, titles): every receiver words them in its language.
 */

export type NotifyField = 'date' | 'due' | 'deadline' | 'fail';

export interface DueNotification {
  /** Unique key (so a reminder is never repeated): uid|field|hours|target instant */
  key: string;
  nodeId: string;
  nodeUid: string;
  field: NotifyField;
  offsetH: number;
  /** When to send it */
  at: Date;
  /** Moment of the event */
  target: Date;
  /** The event is a whole day (no time) */
  dateOnly: boolean;
  /** Civil date of an all-day event, independent of the sender's time zone. */
  calendarDate: string | null;
  /** Title of the step */
  step: string;
  /** Name of the line of the step */
  line: string;
}

/** Reference time of whole-day dates (no reminders in the middle of the night) */
function targetOf(d: ResolvedDate): Date {
  if (!d.dateOnly) return d.date;
  if (d.zone) {
    const wall = wallAt(d.date, d.zone);
    return instantAt(wallDate(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(), ALL_DAY_NOTIFY_HOUR), d.zone);
  }
  return new Date(d.date.getFullYear(), d.date.getMonth(), d.date.getDate(), ALL_DAY_NOTIFY_HOUR, 0, 0, 0);
}

/** Reminders whose sending moment falls between `from` (excluded) and `to` (included) */
export function dueNotifications(plan: CompiledPlan, ev: Evaluation, from: Date, to: Date): DueNotification[] {
  const out: DueNotification[] = [];
  const laneName = new Map(plan.lanes.map((l) => [l.id, l.name]));
  for (const id of plan.topo) {
    const n = plan.nodes[id];
    const ne = ev.nodes[id];
    if (!n || !ne || n.kind === 'start' || n.kind === 'note') continue;
    if (ne.done || !(ne.status === 'available' || ne.status === 'locked' || ne.status === 'blocked')) continue;
    const lanes = [n.lane, ...n.shared];
    if (lanes.every((l) => ev.lanes[l]?.archived || ev.lanes[l]?.cancelled)) continue;
    const fields: Array<[NotifyField, ResolvedDate | null]> = [
      ['date', ne.timing.scheduled],
      ['due', ne.timing.due],
      ['deadline', ne.timing.hard],
      ['fail', ne.timing.failAt && !ne.timing.hard ? { date: ne.timing.failAt, dateOnly: false } : null],
    ];
    for (const [field, d] of fields) {
      if (!d) continue;
      const target = targetOf(d);
      for (const offsetH of NOTIFY_OFFSETS_HOURS) {
        const at = new Date(target.getTime() - offsetH * HOUR_MS);
        if (at.getTime() <= from.getTime() || at.getTime() > to.getTime()) continue;
        out.push({
          key: `${n.uid}|${field}|${offsetH}|${target.toISOString()}`,
          nodeId: id,
          nodeUid: n.uid,
          field,
          offsetH,
          at,
          target,
          dateOnly: d.dateOnly,
          calendarDate: d.dateOnly ? (d.zone ? wallAt(d.date, d.zone).toISOString().slice(0, 10) : toISODate(d.date)) : null,
          step: n.title,
          line: laneName.get(n.lane) ?? '',
        });
      }
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}
