import { SUMMARY_MAX_PER_KIND } from '@plan/config';
import type { ChangeCode, ChangeItem, ChangeKind, ChangeSummary } from '../api.ts';
import { atomsOf } from '../expr/req.ts';
import type { DateExpr, NodeRecord, PlanDefinition, TaskDef } from '../model.ts';
import { applyDecisionFields, decisionStateOf } from '../engine/decision.ts';

/**
 * Plain summary of what changes when the plan is replaced (an upload or a rollback): what is
 * created, deleted, changed, connected or disconnected, and which progress is lost. Compares by
 * uid (identity), so renaming a key or a title is reported as a change, not as «delete and
 * create». Items are codes with values: the interface words them in the user's language.
 */

const src = (e: DateExpr | null): string => (e ? e.src : '');

function hasProgress(r: NodeRecord | undefined): boolean {
  return !!r && (r.checked || r.choice !== null || r.value !== null || !!r.decision?.confirmed.length || !!r.decision?.discarded.length || !!r.phase || !!r.checklist?.length);
}

type Params = ChangeItem['params'];

function indexTasks(definition: PlanDefinition) {
  const steps = new Map<string, TaskDef>();
  const byKey = new Map<string, TaskDef>();
  const laneCounts = new Map<string, number>();
  const series = new Map<string, TaskDef[]>();
  for (const task of definition.tasks) {
    byKey.set(task.id, task);
    if (task.series) {
      const instances = series.get(task.series.of);
      if (instances) instances.push(task);
      else series.set(task.series.of, [task]);
    } else {
      steps.set(task.uid, task);
      laneCounts.set(task.lane, (laneCounts.get(task.lane) ?? 0) + 1);
    }
  }
  return { steps, byKey, laneCounts, series, laneNames: new Map(definition.lanes.map((line) => [line.id, line.name])) };
}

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
  const counts: Record<ChangeKind, number> = { create: 0, delete: 0, change: 0, connect: 0, disconnect: 0, state: 0, info: 0 };
  const hidden = new Map<ChangeKind, number>();
  const add = (kind: ChangeKind, target: ChangeItem['target'], code: ChangeCode, params: Params = {}) => {
    counts[kind]++;
    if (counts[kind] <= SUMMARY_MAX_PER_KIND) items.push({ kind, target, code, params });
    else hidden.set(kind, (hidden.get(kind) ?? 0) + 1);
  };
  const finish = (samePlan: boolean, lostProgress: number): ChangeSummary => {
    for (const [kind, count] of hidden) items.push({ kind, target: 'plan', code: 'more', params: { count } });
    if (!items.length) items.push({ kind: 'info', target: 'plan', code: 'nothing', params: {} });
    return { items, counts, samePlan, lostProgress };
  };

  if (!prev) {
    add('create', 'plan', 'plan-new', { title: next.title, lines: next.lanes.length, steps: next.tasks.filter((task) => task.series === null).length });
    return finish(true, 0);
  }
  const previous = indexTasks(prev);
  const proposed = indexTasks(next);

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
  for (const l of next.lanes) {
    const p = prevLanes.get(l.uid);
    if (!p) {
      add('create', 'line', 'line-new', { name: l.name, steps: proposed.laneCounts.get(l.id) ?? 0 });
      continue;
    }
    if (p.name !== l.name) add('change', 'line', 'line-renamed', { from: p.name, to: l.name });
    if ((p.objective ?? '') !== (l.objective ?? '')) {
      const goal = l.objective ? proposed.byKey.get(l.objective) : undefined;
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
  for (const p of prev.lanes) if (!nextLanes.has(p.uid)) add('delete', 'line', 'line-deleted', { name: p.name, steps: previous.laneCounts.get(p.id) ?? 0 });

  /* Steps (series instances are compared through the step that generates them) */
  const prevTasks = previous.steps;
  const nextTasks = proposed.steps;
  const laneName = (index: ReturnType<typeof indexTasks>, id: string) => index.laneNames.get(id) ?? id;
  let lostProgress = 0;

  /** Progress written in the file («state») that changes what is stored */
  const declaredChange = (t: TaskDef) => {
    const d = t.declared;
    if (!d) return;
    const rec = state[t.uid];
    const before = decisionStateOf(rec);
    const after = decisionStateOf(applyDecisionFields(rec, d));
    const doneNow = !!rec?.checked || before.confirmed.length > 0;
    const doneThen = (d.checked ?? rec?.checked ?? false) || after.confirmed.length > 0;
    if (doneThen && !doneNow) add('state', 'step', 'step-done', { title: t.title });
    else if (!doneThen && doneNow) add('state', 'step', 'step-undone', { title: t.title });
    if (t.kind === 'decision' && (JSON.stringify(before.confirmed) !== JSON.stringify(after.confirmed) || JSON.stringify(before.discarded) !== JSON.stringify(after.discarded))) {
      add('state', 'step', 'decision-options-changed', {
        title: t.title,
        previousConfirmed: before.confirmed.join(', '), confirmed: after.confirmed.join(', '),
        previousDiscarded: before.discarded.join(', '), discarded: after.discarded.join(', '),
      });
    }
  };

  for (const t of nextTasks.values()) {
    const p = prevTasks.get(t.uid);
    declaredChange(t);
    if (!p) {
      add('create', 'step', 'step-new', { title: t.title, line: laneName(proposed, t.lane) });
      continue;
    }
    if (p.title !== t.title) add('change', 'step', 'step-renamed', { from: p.title, to: t.title });
    if (p.lane !== t.lane) add('change', 'step', 'step-moved', { title: t.title, from: laneName(previous, p.lane), to: laneName(proposed, t.lane) });
    if (p.kind !== t.kind) add('change', 'step', 'step-type', { title: t.title, from: p.kind, to: t.kind });
    if (p.kind === 'decision' && t.kind === 'decision' && (p.decisionMode ?? 'one') !== (t.decisionMode ?? 'one'))
      add('change', 'step', 'decision-mode-changed', { title: t.title, from: p.decisionMode ?? 'one', to: t.decisionMode ?? 'one' });
    if (p.group?.parent !== t.group?.parent || p.group?.order !== t.group?.order || p.group?.container !== t.group?.container)
      add('change', 'step', 'group-changed', {
        title: t.title, from: p.group?.parent ? prevTasks.get(p.group.parent)?.title ?? '—' : '—', to: t.group?.parent ? nextTasks.get(t.group.parent)?.title ?? '—' : '—',
        beforeOrder: p.group?.order ?? '—', order: t.group?.order ?? '—', beforeContainer: Number(!!p.group?.container), container: Number(!!t.group?.container),
      });
    const cmp = (field: string, a: DateExpr | null, b: DateExpr | null) => {
      if (src(a) !== src(b)) add('change', 'step', 'step-date', { title: t.title, field, from: src(a), to: src(b) });
    };
    cmp('date', p.timing.date, t.timing.date);
    cmp('end', p.timing.dateEnd, t.timing.dateEnd);
    cmp('due', p.timing.due, t.timing.due);
    cmp('deadline', p.timing.hard, t.timing.hard);
    const sharedA = new Set(p.shared);
    const sharedB = new Set(t.shared);
    for (const x of sharedB) if (!sharedA.has(x)) add('change', 'step', 'step-shared', { title: t.title, line: laneName(proposed, x) });
    for (const x of sharedA) if (!sharedB.has(x)) add('change', 'step', 'step-unshared', { title: t.title, line: laneName(previous, x) });
    if (p.options || t.options) {
      const a = new Set((p.options ?? []).map((o) => o.label));
      const b = new Set((t.options ?? []).map((o) => o.label));
      for (const x of b) if (!a.has(x)) add('change', 'step', 'option-added', { title: t.title, option: x });
      for (const x of a) if (!b.has(x)) add('change', 'step', 'option-removed', { title: t.title, option: x });
      const progress = decisionStateOf(state[t.uid]);
      for (const option of progress.confirmed) if (!b.has(option)) add('state', 'step', 'choice-lost', { title: t.title, option });
    }
    const seriesA = previous.series.get(p.id)?.length ?? 0;
    const seriesB = proposed.series.get(t.id)?.length ?? 0;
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
    const ra = reqUids(p, previous.byKey);
    const rb = reqUids(t, proposed.byKey);
    for (const [uid, title] of rb) if (!ra.has(uid)) add('connect', 'step', 'step-requires', { title: t.title, ref: title });
    for (const [uid, title] of ra) if (!rb.has(uid)) add('disconnect', 'step', 'step-unrequires', { title: t.title, ref: title });
  }
  for (const p of prevTasks.values()) {
    if (nextTasks.has(p.uid)) continue;
    const instances = previous.series.get(p.id) ?? [];
    const progress = hasProgress(state[p.uid]) || instances.some((x) => hasProgress(state[x.uid]));
    if (progress) lostProgress++;
    const count = files[p.uid] ?? 0;
    if (count) add('delete', 'step', 'files-lost', { title: p.title, count });
    else add('delete', 'step', progress ? 'step-deleted-progress' : 'step-deleted', { title: p.title });
  }

  return finish(samePlan, lostProgress);
}
