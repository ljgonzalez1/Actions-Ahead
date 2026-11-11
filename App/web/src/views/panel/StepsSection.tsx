import { PANEL_UI } from '@plan/config';
import type { CompiledPlan, Evaluation, NodeEval, PlanNode } from '@plan/core';
import { useDeferredValue, useMemo, useState } from 'react';
import { setArchived, toggleCollapse } from '../../app/edits.ts';
import { loadFolds, saveFolds } from '../../app/folds.ts';
import { inOpenTab, useOutsideTab } from '../../app/plan.ts';
import { acknowledgeFailure, toggle } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { openDialog, openNode, showOnDiagram } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { statusIcon, statusLine } from '../../lib/describe.ts';
import { pct } from '../../lib/format.ts';
import type { IconName } from '../../lib/icons.ts';
import { StepTimers } from '../ui/Countdown.tsx';
import { TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { ScrollRow } from '../ui/ScrollRow.tsx';
import { searchEntries } from './searchIndex.ts';

type Filter = 'available' | 'pending' | 'all' | 'done';

function matches(f: Filter, ne: NodeEval): boolean {
  switch (f) {
    case 'available':
      return ne.status === 'available';
    case 'pending':
      return !ne.done && (ne.status === 'available' || ne.status === 'locked' || ne.status === 'blocked');
    case 'done':
      return ne.done;
    default:
      return true;
  }
}

/** Results of a search shown at most */
const RESULTS_MAX = 200;

/** Ring of the progress (SVG units) */
const RING_R = 15.5;
const RING_LEN = 2 * Math.PI * RING_R;

/** Last filter of the list (kept while the page is open: going back to the list finds it as it was) */
let lastFilter: Filter = 'available';

/**
 * «Next steps» section: what needs attention and the list by line — of the open tab only, the main
 * tab has every line (APP_FILTRAR). Each line of the list folds on its own (APP_COMPACTAR).
 */
export function StepsSection({ plan, ev }: { plan: CompiledPlan; ev: Evaluation }) {
  const { m } = useI18n();
  const [filter, setFilterState] = useState<Filter>(lastFilter);
  const setFilter = (f: Filter) => {
    lastFilter = f;
    setFilterState(f);
  };
  const [query, setQuery] = useState('');
  const [tags, setTags] = useState<readonly string[]>([]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(loadFolds);
  const q = useDeferredValue(query).trim();
  const lines = useStore((s) => s.lines);
  const attachments = useStore((s) => s.attachments);
  const tabs = useStore((s) => s.tabs);
  const lineTabs = useStore((s) => s.lineTabs);
  const outside = useOutsideTab();

  const lanes = plan.lanes.filter((l) => !l.synthetic && !l.archived && !outside?.has(l.id));
  const laneKeys = lanes.map((l) => l.id).join('|');

  const attention = useMemo(() => {
    const shown = (id: string) => {
      const n = plan.nodes[id];
      return !!n && inOpenTab(n, outside) && !ev.lanes[n.lane]?.archived;
    };
    const pick = (pred: (id: string) => boolean) => plan.topo.filter((id) => shown(id) && pred(id)).map((id) => plan.nodes[id]).filter((n): n is PlanNode => !!n);
    return {
      roots: ev.roadblocks.filter(shown).map((id) => plan.nodes[id]).filter((n): n is PlanNode => !!n),
      impossible: pick((id) => !!ev.nodes[id]?.impossible && !ev.nodes[id]?.done),
      upcoming: pick((id) => {
        const ne = ev.nodes[id];
        return !!ne && !ne.done && ne.timing.upcoming && (ne.status === 'available' || ne.status === 'locked');
      }),
      risky: pick((id) => !!ev.nodes[id]?.risk && !ev.nodes[id]?.done),
    };
  }, [plan, ev, outside]);

  // Progress of the lines shown (the whole plan in the main tab)
  const scope = useMemo(() => {
    if (!outside) return { progress: ev.progress, available: ev.available.length };
    const progress = { done: 0, total: 0 };
    for (const l of laneKeys ? laneKeys.split('|') : []) {
      const p = ev.lanes[l]?.progress;
      if (p) {
        progress.done += p.done;
        progress.total += p.total;
      }
    }
    return { progress, available: ev.available.filter((id) => inOpenTab(plan.nodes[id], outside)).length };
  }, [plan, ev, outside, laneKeys]);
  const percent = pct(scope.progress.done, scope.progress.total);

  const setFold = (uid: string, fold: boolean) =>
    setFolded((cur) => {
      const next = new Set(cur);
      if (fold) next.add(uid);
      else next.delete(uid);
      saveFolds(next);
      return next;
    });
  const foldAll = (fold: boolean) =>
    setFolded((cur) => {
      const next = new Set(cur);
      for (const l of lanes) {
        if (fold) next.add(l.uid);
        else next.delete(l.uid);
      }
      saveFolds(next);
      return next;
    });
  const allFolded = lanes.length > 0 && lanes.every((l) => folded.has(l.uid));

  // Tags of the steps of the lines shown, with how many steps have each one
  const tagCounts = useMemo(() => {
    const shown = new Set(laneKeys.split('|'));
    const counts = new Map<string, number>();
    for (const id of plan.topo) {
      const n = plan.nodes[id];
      if (!n || !shown.has(n.lane)) continue;
      for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [plan, laneKeys]);
  const searching = q !== '' || tags.length > 0;
  const results = useMemo(() => {
    if (!searching) return [];
    const shown = new Map(lanes.map((l) => [l.id, l]));
    const byOwner = new Map<string, string[]>();
    for (const attachment of attachments) {
      const names = byOwner.get(attachment.owner) ?? [];
      names.push(attachment.name);
      byOwner.set(attachment.owner, names);
    }
    const tabNames = new Map(tabs.map((tab) => [tab.uid, tab.name]));
    const candidates = plan.topo.flatMap((id) => {
      const n = plan.nodes[id];
      const ne = ev.nodes[id];
      if (!n || !ne || n.kind === 'note' || n.kind === 'start' || !shown.has(n.lane) || !matches(filter, ne)) return [];
      const lane = shown.get(n.lane);
      return [{ ...n, lineName: lane?.name ?? '',
        tabNames: (lineTabs[lane?.uid ?? ''] ?? []).map((uid) => tabNames.get(uid) ?? '').filter(Boolean),
        attachmentNames: [...(byOwner.get(n.uid) ?? []), ...(byOwner.get(lane?.uid ?? '') ?? [])], }];
    });
    return searchEntries(candidates, q, tags, RESULTS_MAX);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searching, q, tags, plan, ev, filter, laneKeys, attachments, tabs, lineTabs]);
  // A search looks among every step at first (the status chips can narrow it afterwards)
  const startSearch = () => {
    if (!searching) setFilter('all');
  };
  const toggleTag = (t: string) => {
    startSearch();
    setTags((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  };
  const filters: Array<{ id: Filter; label: string }> = [
    { id: 'available', label: m.status.available },
    { id: 'pending', label: m.status.locked },
    { id: 'all', label: m.common.all },
    { id: 'done', label: m.status.done },
  ];

  return (
    <div className="stack pb-6">
      <div className="card progress-card">
        <div className="progress-ring">
          <svg viewBox="0 0 36 36" aria-hidden="true">
            <circle cx="18" cy="18" r={RING_R} className="ring-bg" />
            <circle cx="18" cy="18" r={RING_R} className="ring-fg" strokeDasharray={`${(percent / 100) * RING_LEN} ${RING_LEN}`} />
          </svg>
          <span>{m.common.count({ n: percent })}%</span>
        </div>
        <div className="min-w-0">
          <p className="text-strong">{ev.planCompleted && !outside ? m.panels.planDone : m.topbar.progress(scope.progress)}</p>
          <p className="muted small">{scope.available ? m.chips.value({ label: m.panels.available, value: m.common.count({ n: scope.available }) }) : m.panels.nothingAvailable}</p>
        </div>
      </div>

      <div className="step-search" role="search">
        <TextField
          label={m.panels.search}
          type="search"
          value={query}
          onChange={(v) => {
            if (v.trim()) startSearch();
            setQuery(v);
          }}
          icon="search"
          placeholder={m.panels.searchHint}
          spellCheck={false}
          maxLength={120}
        />
        {tagCounts.length > 0 && (
          <ScrollRow className="chip-row scroll-x tag-filter" role="group" aria-label={m.panels.tagFilter}>
            <Icon name="tag" className="text-muted" />
            {tagCounts.map(([t, n]) => (
              <button key={t} type="button" className="chip chip-tag" aria-pressed={tags.includes(t)} onClick={() => toggleTag(t)}>
                {t}
                <span className="chip-count">{n}</span>
              </button>
            ))}
          </ScrollRow>
        )}
      </div>

      {!searching && attention.roots.length > 0 && (
        <section aria-label={m.panels.roadblocks} className="card card-error">
          <h3 className="card-title">
            <Icon name="dangerous" /> {m.panels.roadblocks}
          </h3>
          {attention.roots.map((n) => (
            <div key={n.uid} className="attention-row">
              <button type="button" className="link-btn flex-1 text-left" onClick={() => showOnDiagram(n.id)}>
                {n.title}
              </button>
              <button type="button" className="btn btn-tonal btn-sm" onClick={() => void acknowledgeFailure(n.id, true)}>
                {m.sheet.acceptFailure}
              </button>
            </div>
          ))}
          <p className="field-hint">{m.sheet.acceptHint}</p>
        </section>
      )}

      {!searching && (attention.upcoming.length > 0 || attention.impossible.length > 0 || attention.risky.length > 0) && (
        <section aria-label={m.panels.upcoming} className="card">
          {attention.impossible.map((n) => (
            <Attention key={`i${n.uid}`} icon="dangerous" tone="text-error" label={m.status.impossible} node={n} />
          ))}
          {attention.upcoming.map((n) => (
            <Attention key={`u${n.uid}`} icon="bolt" tone="text-warn" label={statusLine(plan, n, ev.nodes[n.id] as NodeEval, ev)} node={n} />
          ))}
          {attention.risky.map((n) => (
            <Attention key={`r${n.uid}`} icon="warning" tone="text-warn" label={m.status.risk} node={n} />
          ))}
        </section>
      )}

      <div className="steps-tools">
        <ScrollRow outerClassName="flex-1" className="chip-row scroll-x" role="radiogroup" aria-label={m.panels.filter}>
          {filters.map((f) => (
            <button key={f.id} type="button" role="radio" aria-checked={filter === f.id} className="chip" onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </ScrollRow>
        {!searching && lanes.length > 1 && (
          <IconButton icon={allFolded ? 'expandMore' : 'expandLess'} label={allFolded ? m.panels.unfoldAll : m.panels.foldAll} onClick={() => foldAll(!allFolded)} className="icon-btn-sm" />
        )}
      </div>

      {searching && (
        <section aria-label={m.panels.results({ n: results.length })} className="card search-results">
          <div className="search-results-head">
            <span className="text-strong">{m.panels.results({ n: results.length })}</span>
            <button
              type="button"
              className="btn btn-text btn-sm"
              onClick={() => {
                setQuery('');
                setTags([]);
              }}
            >
              <Icon name="close" />
              {m.panels.clearSearch}
            </button>
          </div>
          {results.length === 0 ? (
            <p className="muted small">{m.panels.noResults}</p>
          ) : (
            <ul>
              {results.map((n) => (
                <StepRow key={n.uid} plan={plan} ev={ev} node={n} ne={ev.nodes[n.id] as NodeEval} showLine />
              ))}
            </ul>
          )}
        </section>
      )}

      {!searching && lanes.length === 0 && (
        <div className="card stack-sm">
          <p>{m.diagram.emptyHint}</p>
          <button type="button" className="btn btn-filled self-start" onClick={() => openDialog({ kind: 'wizard', mode: 'line', line: null })}>
            <Icon name="wand" />
            {m.diagram.createLine}
          </button>
        </div>
      )}

      {!searching && lanes.map((lane) => {
        const le = ev.lanes[lane.id];
        if (!le) return null;
        const ids = plan.topo.filter((id) => plan.nodes[id]?.lane === lane.id && plan.nodes[id]?.kind !== 'note' && matches(filter, ev.nodes[id] as NodeEval));
        const collapsed = lines[lane.uid]?.collapsed ?? false;
        const isFolded = folded.has(lane.uid);
        const listId = `steps-of-${lane.uid}`;
        return (
          <section key={lane.uid} aria-label={lane.name} style={cssVars({ lc: laneVar(lane.id) })} className={`lane-group ${isFolded ? 'is-folded' : ''}`}>
            <div className={`lane-group-head ${le.status === 'completed' ? 'is-done' : ''}`}>
              <button type="button" className="lane-group-toggle" aria-expanded={!isFolded} aria-controls={listId} onClick={() => setFold(lane.uid, !isFolded)} title={isFolded ? m.panels.unfoldLine : m.panels.foldLine}>
                <Icon name={isFolded ? 'chevronRight' : 'expandMore'} className="lane-group-chevron" />
                <span className="line-badge">{lane.id.slice(0, 6)}</span>
                <h3>{lane.name}</h3>
                {isFolded && ids.length > 0 && <span className="chip-count">{m.common.count({ n: ids.length })}</span>}
              </button>
              {le.status !== 'active' && <span className={`tag tag-${le.status}`}>{m.lineStatus[le.status]}</span>}
              <span className="lane-count">{m.diagram.lineProgress(le.progress)}</span>
              <IconButton icon="addCircle" label={`${m.diagram.addStep}: ${lane.name}`} onClick={() => openDialog({ kind: 'wizard', mode: 'step', line: lane.uid })} className="icon-btn-sm" />
              <IconButton icon={collapsed ? 'fitScreen' : 'compress'} label={`${collapsed ? m.panels.expandInDiagram : m.panels.collapseInDiagram}: ${lane.name}`} onClick={() => void toggleCollapse(lane.uid)} className="icon-btn-sm" />
              {le.canArchive && <IconButton icon="archive" label={`${m.diagram.archive}: ${lane.name}`} onClick={() => void setArchived(lane.uid, true)} className="icon-btn-sm" />}
            </div>
            {!isFolded && (
              <div id={listId}>
                {ids.length === 0 ? (
                  <p className="muted small px-3">{filter === 'available' ? m.panels.nothingAvailable : m.calendar.noEvents}</p>
                ) : (
                  <ul>
                    {ids.slice(0, filter === 'all' || filter === 'done' ? undefined : PANEL_UI.groupItems * 4).map((id) => (
                      <StepRow key={plan.nodes[id]?.uid ?? id} plan={plan} ev={ev} node={plan.nodes[id] as PlanNode} ne={ev.nodes[id] as NodeEval} />
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Attention({ icon, tone, label, node }: { icon: IconName; tone: string; label: string; node: PlanNode }) {
  return (
    <button type="button" className="list-row" onClick={() => showOnDiagram(node.id)}>
      <Icon name={icon} className={tone} />
      <span className="min-w-0 flex-1">
        <span className="list-title">{node.title}</span>
        <span className="list-sub">{label}</span>
      </span>
    </button>
  );
}

function StepRow({ plan, ev, node, ne, showLine = false }: { plan: CompiledPlan; ev: Evaluation; node: PlanNode; ne: NodeEval; showLine?: boolean }) {
  const { m } = useI18n();
  const busy = useStore((s) => !!s.busy[node.uid]);
  const release = ne.timing.notBefore?.date.getTime();
  const blockedForDays = release !== undefined && release - ev.now.getTime() > 3 * 86_400_000;
  const disabled = blockedForDays || !(ne.status === 'available' || ne.done || (ne.status === 'failed' && ne.ready && (ne.failedBy === 'late' || ne.failedBy === 'deadline')));
  return (
    <li className={`step-row ${ne.timing.upcoming && !ne.done ? 'is-upcoming' : ''}`}>
      {node.checkable ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={ne.record.checked}
          aria-disabled={disabled}
          aria-label={`${ne.record.checked ? m.sheet.uncheck : m.sheet.check}: ${node.title}`}
          className="checkbox"
          aria-busy={busy || undefined}
          onClick={() => (disabled ? openNode(node.id, { sheet: true, from: 'next' }) : void toggle(node.id))}
        >
          <span>{busy ? <Busy /> : ne.record.checked && <Icon name="check" />}</span>
        </button>
      ) : (
        <span className="checkbox">
          <Icon name={statusIcon(node.kind, ne)} className={ne.done ? 'text-lane' : 'text-muted'} label={m.status[ne.status]} />
        </span>
      )}
      <button type="button" className="step-row-main" onClick={() => openNode(node.id, { sheet: true, from: 'next' })} style={showLine ? cssVars({ lc: laneVar(node.lane) }) : undefined}>
        <span className={`list-title ${ne.done ? 'is-done' : ''}`}>
          {showLine && <span className="line-badge line-badge-sm">{node.lane.slice(0, 6)}</span>}
          {node.title}
        </span>
        {showLine && node.tags.length > 0 && <span className="step-row-tags">{node.tags.map((t) => `#${t}`).join(' ')}</span>}
        <span className={`list-sub ${ne.status === 'failed' ? 'text-error' : ''}`}>{statusLine(plan, node, ne, ev)}</span>
        <StepTimers ne={ne} now={ev.now} compact />
      </button>
    </li>
  );
}
