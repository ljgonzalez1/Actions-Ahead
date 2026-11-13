import { getState, update } from './store.ts';
import type { PracticeState } from './types.ts';

/**
 * The guided practice (optional and repeatable: offered at the end of the tour, and in Settings →
 * About): the person builds a small plan by hand while a panel of instructions follows the plan
 * (views/tutorial/Practice.tsx, the rules in lib/practiceModel.ts). It is kept on this device per
 * account, so a reload or a closed tab comes back to the same practice.
 */

const KEY_PREFIX = 'ap:practice:';
const keyOf = (userId: number): string => `${KEY_PREFIX}${userId}`;

function save(userId: number, p: PracticeState | null): void {
  try {
    if (p) localStorage.setItem(keyOf(userId), JSON.stringify(p));
    else localStorage.removeItem(keyOf(userId));
  } catch {
    /* storage blocked: the practice lasts while the page is open */
  }
}

function read(userId: number): PracticeState | null {
  try {
    const raw = localStorage.getItem(keyOf(userId));
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PracticeState>;
    if (typeof p.startedAt !== 'number' || !Array.isArray(p.baseline)) return null;
    return { startedAt: p.startedAt, baseline: p.baseline.filter((x): x is string => typeof x === 'string'), collapsed: p.collapsed === true };
  } catch {
    return null;
  }
}

/** Starts (or starts again) the practice: the lines the plan has now are not part of it */
export function startPractice(): void {
  const s = getState();
  if (!s.session || !s.data) return;
  const practice: PracticeState = { startedAt: Date.now(), baseline: s.data.plan.lanes.filter((l) => !l.synthetic).map((l) => l.uid), collapsed: false };
  save(s.session.id, practice);
  update({ practice });
}

/** Ends the practice (what was created stays in the plan) */
export function stopPractice(): void {
  const s = getState();
  if (s.session) save(s.session.id, null);
  update({ practice: null });
}

export function setPracticeCollapsed(collapsed: boolean): void {
  const s = getState();
  if (!s.practice) return;
  const practice = { ...s.practice, collapsed };
  if (s.session) save(s.session.id, practice);
  update({ practice });
}

/** The practice of this account on this device, after a reload (or nothing) */
export function restorePractice(): void {
  const s = getState();
  if (!s.session || s.practice) return;
  const p = read(s.session.id);
  if (p) update({ practice: p });
}
