import { newUid } from '../uid.ts';
import type { PlanDocument } from './document.ts';
import { FORMAT_VERSION } from './spec.ts';

const pad = (n: number) => String(n).padStart(2, '0');

export const isoDay = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The minimum a plan needs to exist: its data, no lines yet (an empty whiteboard) */
export function minimalDocument(title: string, now: Date = new Date()): PlanDocument {
  return { format: FORMAT_VERSION, plan: { uid: newUid(), title, start: isoDay(now) }, timeline: [], lines: [] };
}
