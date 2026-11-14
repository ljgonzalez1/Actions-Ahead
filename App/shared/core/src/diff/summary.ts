import { SUMMARY_MAX_PER_KIND } from '@plan/config';
import type { ChangeCode, ChangeItem, ChangeKind, ChangeSummary } from '../api.ts';
import { atomsOf } from '../expr/req.ts';
import type { DateExpr, NodeRecord, PlanDefinition, TaskDef } from '../model.ts';

/**
 * Plain summary of what changes when the plan is replaced (an upload or a rollback): what is
 * created, deleted, changed, connected or disconnected, and which progress is lost. Compares by
 * uid (identity), so renaming a key or a title is reported as a change, not as «delete and
 * create». Items are codes with values: the interface words them in the user's language.
 */

const src = (e: DateExpr | null): string => (e ? e.src : '');

function hasProgress(r: NodeRecord | undefined): boolean {
  return !!r && (r.checked || r.choice !== null || !!r.choices?.length || !!r.discarded?.length || r.value !== null);
}

type Params = ChangeItem['params'];

/**
 * @param state progress of the steps (by uid)
 * @param files number of attached files of each step (by uid): steps that disappear lose them
 */
export function summarizeChanges(
  prev: PlanDefinition | null,
  next: PlanDefinition,
  state: Readonly<Record<string, NodeRecord | undefined>> = {},
  files: Readonly<Record<string, number>> = {},
): ChangeSummary {
  const items: ChangeItem[] = [];
  const add = (kind: ChangeKind, target: ChangeItem['target'], code: ChangeCode, params: Params = {}) => items.push({ kind, target, code, params });
  const ownSteps = (def: PlanDefinition) => def.tasks.filter((t) => t.series === null);

  if (!prev) {
    add('create', 'plan', 'plan-new', { title: next.title, lines: next.lanes.length, steps: ownSteps(next).length });
    return finish(items, true, 0);
  }

  const samePlan = prev.uid === next.uid;
  if (!samePlan) add('info', 'plan', 'plan-different');
  if (prev.title !== next.title) add('change', 'plan', 'plan-renamed', { from: prev.title, to: next.title });
  if ((prev.start ?? '') !== (next.start ?? '')) add('change', 'plan', 'plan-start', { from: prev.start ?? '', to: next.start ?? '' });

  /* Tabs (compared by uid; lines name them by key) */
  const prevTabs = new Map(prev.tabs.map((t) => [t.uid, t]));
  const nextTabs = new Map(next.tabs.map((t) => [t.uid, t]));
  for (const t of next.tabs) {
    const p = prevTabs.get(t.uid);
    if (!p) add('create', 'plan', 'tab-new', { name: t.name });
    else if (p.name !== t.name) add('change', 'plan', 'tab-renamed', { from: p.name, to: t.name });
  }
  for (const p of prev.tabs) if (!nextTabs.has(p.uid)) add('delete', 'plan', 'tab-deleted', { name: p.name });
  const tabUids = (def: PlanDefinition, keys: readonly string[]) => {
    const byKey = new Map(def.tabs.map((t) => [t.id, t.uid]));
    return new Set(keys.map((k) => byKey.get(k)).filter((u): u is string => !!u));
  };

  /* Lines */
  const prevLanes = new Map(prev.lanes.map((l) => [l.uid, l]));
  const nextLanes = new Map(next.lanes.map((l) => [l.uid, l]));
  const countSteps = (def: PlanDefinition, laneId: string) => def.tasks.filter((t) => t.lane === laneId && t.series === null).length;
  for (const l of next.lanes) {
    const p = prevLanes.get(l.uid);
    if (!p) {
      add('create', 'line', 'line-new', { name: l.name, steps: countSteps(next, l.id) });
      continue;
    }
    if (p.name !== l.name) add('change', 'line', 'line-renamed', { from: p.name, to: l.name });
    if ((p.objective ?? '') !== (l.objective ?? '')) {
      const goal = next.tasks.find((t) => t.id === l.objective);
      add('change', 'line', 'line-goal', { name: l.name, goal: goal?.title ?? '' });
    }
    if (p.cancelled !== l.cancelled) add('state', 'line', l.cancelled ? 'line-cancelled' : 'line-uncancelled', { name: l.name });
    if (p.archived !== l.archived) add('state', 'line', l.archived ? 'line-archived' : 'line-unarchived', { name: l.name });
    if (p.priority !== l.priority) add('change', 'line', 'line-priority', { name: l.name, from: p.priority, to: l.priority });
    const ta = tabUids(prev, p.tabs);
    const tb = tabUids(next, l.tabs);
    if (ta.size !== tb.size || [...tb].some((u) => !ta.has(u))) {
      const names = next.tabs.filter((t) => tb.has(t.uid)).map((t) => t.name);
      add('change', 'line', 'line-tabs', { name: l.name, tabs: names.join(', ') });
    }
  }
  for (const p of prev.lanes) if (!nextLanes.has(p.uid)) add('delete', 'line', 'line-deleted', { name: p.name, steps: countSteps(prev, p.id) });

  /* Steps (series instances are compared through the step that generates them) */
  const own = (def: PlanDefinition) => new Map(ownSteps(def).map((t) => [t.uid, t]));
  const prevTasks = own(prev);
  const nextTasks = own(next);
  const laneName = (def: PlanDefinition, id: string) => def.lanes.find((l) => l.id === id)?.name ?? id;
  const prevByKey = new Map(prev.tasks.map((t) => [t.id, t]));
  const nextByKey = new Map(next.tasks.map((t) => [t.id, t]));
  let lostProgress = 0;

  /** Progress written in the file («state») that changes what is stored */
  const declaredChange = (t: TaskDef) => {
    const d = t.declared;
    if (!d) return;
    const rec = state[t.uid];
    const doneNow = !!rec && (rec.checked || rec.choice !== null || !!rec.choices?.length);
    const doneThen = d.choices !== undefined ? d.choices.length > 0 : d.choice !== undefined ? d.choice !== null || (d.checked ?? rec?.checked ?? false) : (d.checked ?? doneNow);
    if (doneThen && !doneNow) add('state', 'step', 'step-done', { title: t.title });
    else if (!doneThen && doneNow) add('state', 'step', 'step-undone', { title: t.title });
  };

  for (const t of nextTasks.values()) {
    const p = prevTasks.get(t.uid);
    declaredChange(t);
    if (!p) {
      add('create', 'step', 'step-new', { title: t.title, line: laneName(next, t.lane) });
      continue;
    }
    if (p.title !== t.title) add('change', 'step', 'step-renamed', { from: p.title, to: t.title });
    if (p.lane !== t.lane) add('change', 'step', 'step-moved', { title: t.title, from: laneName(prev, p.lane), to: laneName(next, t.lane) });
    if (p.kind !== t.kind) add('change', 'step', 'step-type', { title: t.title, from: p.kind, to: t.kind });
    const cmp = (field: string, a: DateExpr | null, b: DateExpr | null) => {
      if (src(a) !== src(b)) add('change', 'step', 'step-date', { title: t.title, field, from: src(a), to: src(b) });
    };
    cmp('date', p.timing.date, t.timing.date);
    cmp('end', p.timing.dateEnd, t.timing.dateEnd);
    cmp('due', p.timing.due, t.timing.due);
    cmp('deadline', p.timing.hard, t.timing.hard);
    const sharedA = new Set(p.shared);
    const sharedB = new Set(t.shared);
    for (const x of sharedB) if (!sharedA.has(x)) add('change', 'step', 'step-shared', { title: t.title, line: laneName(next, x) });
    for (const x of sharedA) if (!sharedB.has(x)) add('change', 'step', 'step-unshared', { title: t.title, line: laneName(prev, x) });
    if (p.options || t.options) {
      const a = new Set((p.options ?? []).map((o) => o.label));
      const b = new Set((t.options ?? []).map((o) => o.label));
      for (const x of b) if (!a.has(x)) add('change', 'step', 'option-added', { title: t.title, option: x });
      for (const x of a) if (!b.has(x)) add('change', 'step', 'option-removed', { title: t.title, option: x });
      const rec = state[t.uid];
      if (rec?.choice && !b.has(rec.choice) && !(rec.choices ?? []).some((uid) => t.options?.some((o) => o.uid === uid))) add('state', 'step', 'choice-lost', { title: t.title, option: rec.choice });
    }
    const seriesA = prev.tasks.filter((x) => x.series?.of === p.id).length;
    const seriesB = next.tasks.filter((x) => x.series?.of === t.id).length;
    if (seriesA !== seriesB) add('change', 'step', 'series-changed', { title: t.title, from: seriesA, to: seriesB });
    if ((p.kind === 'task' || p.kind === 'wait' || p.kind === 'doc' || p.kind === 'cloud') && (t.kind === 'milestone' || t.kind === 'junction') && state[t.uid]?.checked)
      add('state', 'step', 'now-automatic', { title: t.title });

    // Connections (requirements), compared by the identity of the required step
    const reqUids = (task: TaskDef, byKey: Map<string, TaskDef>) =>
      new Map(
        atomsOf(task.req)
          .map((x) => byKey.get(x.id))
          .filter((x): x is TaskDef => !!x)
          .map((x) => [x.series ? (byKey.get(x.series.of)?.uid ?? x.uid) : x.uid, x.series ? (byKey.get(x.series.of)?.title ?? x.title) : x.title]),
      );
    const ra = reqUids(p, prevByKey);
    const rb = reqUids(t, nextByKey);
    for (const [uid, title] of rb) if (!ra.has(uid)) add('connect', 'step', 'step-requires', { title: t.title, ref: title });
    for (const [uid, title] of ra) if (!rb.has(uid)) add('disconnect', 'step', 'step-unrequires', { title: t.title, ref: title });
  }
  for (const p of prevTasks.values()) {
    if (nextTasks.has(p.uid)) continue;
    const instances = prev.tasks.filter((x) => x.series?.of === p.id);
    const progress = hasProgress(state[p.uid]) || instances.some((x) => hasProgress(state[x.uid]));
    if (progress) lostProgress++;
    const count = files[p.uid] ?? 0;
    if (count) add('delete', 'step', 'files-lost', { title: p.title, count });
    else add('delete', 'step', progress ? 'step-deleted-progress' : 'step-deleted', { title: p.title });
  }

  return finish(items, samePlan, lostProgress);
}

function finish(items: ChangeItem[], samePlan: boolean, lostProgress: number): ChangeSummary {
  const counts: Record<ChangeKind, number> = { create: 0, delete: 0, change: 0, connect: 0, disconnect: 0, state: 0, info: 0 };
  for (const it of items) counts[it.kind]++;
  // Short: up to SUMMARY_MAX_PER_KIND items of each kind, plus one item telling how many more
  const shown: ChangeItem[] = [];
  const perKind = new Map<ChangeKind, number>();
  const hiddenByKind = new Map<ChangeKind, number>();
  for (const it of items) {
    const n = perKind.get(it.kind) ?? 0;
    if (n < SUMMARY_MAX_PER_KIND) shown.push(it);
    else hiddenByKind.set(it.kind, (hiddenByKind.get(it.kind) ?? 0) + 1);
    perKind.set(it.kind, n + 1);
  }
  for (const [kind, n] of hiddenByKind) shown.push({ kind, target: 'plan', code: 'more', params: { count: n } });
  if (!items.length) shown.push({ kind: 'info', target: 'plan', code: 'nothing', params: {} });
  return { items: shown, counts, samePlan, lostProgress };
}
