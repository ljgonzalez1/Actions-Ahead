import { eventLabels } from '../../i18n/v8.ts';
import { UI_TIMING } from '@plan/config';
import { classifyEvent, checklistLeaves, decisionStateOf, explainReq, formatAmount, fundsBalances, toISODate, type ChecklistItem, type CompiledPlan, type Evaluation, type NodeEval, type PlanNode, type ResolvedDate, type StepAttempts } from '@plan/core';
import { correctionMessages, decisionMessages, v8Messages } from '@plan/i18n';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../../app/api.ts';
import { acknowledgeFailure, choose, runIntent, setValue, tickItem, toggle } from '../../app/progress.ts';
import { useStore } from '../../app/store.ts';
import { backToList, closeSheet, errorText, openDialog, openEditor, openNode, sheetOpenedAt, showOnDiagram } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { cssVars, laneVar } from '../../lib/colors.ts';
import { statusIcon, statusLine } from '../../lib/describe.ts';
import { full, relDays, short } from '../../lib/format.ts';
import type { IconName } from '../../lib/icons.ts';
import { detectPlatform } from '../../lib/platform.ts';
import { AttachmentList } from '../attachments/AttachmentList.tsx';
import { StepTimers } from '../ui/Countdown.tsx';
import { Connections } from './Connections.tsx';
import { GroupNavigation } from './GroupNavigation.tsx';
import { BlockerDetails } from './BlockerList.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Markdown } from '../ui/Markdown.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { Busy } from '../ui/Lottie.tsx';

const SAFE_PROTOCOLS = ['https:', 'http:', 'mailto:', 'tel:'];
/** Phone numbers have at least this many digits */
const PHONE_MIN_DIGITS = 6;
/** Indentation of nested requirements (rem per level) */
const REQ_INDENT_REM = 0.9;

/** Only web, e-mail and phone links are opened (never javascript: or data:) */
function safeHref(url: string): string | null {
  try {
    const u = new URL(url);
    return SAFE_PROTOCOLS.includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

function contactHref(c: string): string | null {
  const v = c.trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return `mailto:${v}`;
  const digits = v.replace(/[^\d+]/g, '');
  if (digits.replace(/\D/g, '').length >= PHONE_MIN_DIGITS) return `tel:${digits}`;
  return safeHref(v);
}

function mapHref(address: string): string {
  const q = encodeURIComponent(address);
  return detectPlatform().ios ? `https://maps.apple.com/?q=${q}` : `https://www.google.com/maps/search/?api=1&query=${q}`;
}

function Row({ icon, label, children, tone }: { icon: IconName; label: string; children: ReactNode; tone?: string }) {
  return (
    <div className="sheet-row">
      <Icon name={icon} className={tone ?? 'text-muted'} />
      <div className="min-w-0 flex-1">
        <p className="sheet-row-label">{label}</p>
        <div className="sheet-row-value">{children}</div>
      </div>
    </div>
  );
}

function DateLine({ d, now }: { d: ResolvedDate; now: Date }) {
  return (
    <>
      {full(d)} <span className="muted">({relDays(d, now)})</span>
    </>
  );
}

function Dates({ node, ne, now }: { node: PlanNode; ne: NodeEval; now: Date }) {
  const { m } = useI18n();
  const s = m.sheet;
  const t = ne.timing;
  const rows: ReactNode[] = [];
  if (t.scheduled)
    rows.push(
      <Row key="date" icon="event" label={s.date}>
        <DateLine d={t.scheduled} now={now} />
        {t.scheduledEnd && <> → {full(t.scheduledEnd)}</>}
      </Row>,
    );
  if (node.timing.duration) rows.push(<Row key="duration" icon="timer" label={s.duration}>{node.timing.duration.src}</Row>);
  if (t.notBefore) rows.push(<Row key="nb" icon="calendar" label={s.notBefore}><DateLine d={t.notBefore} now={now} /></Row>);
  if (t.due) rows.push(<Row key="due" icon="schedule" label={t.overdue ? `${s.due} · ${m.status.late}` : s.due} tone={t.overdue ? 'text-warn' : undefined}><DateLine d={t.due} now={now} /></Row>);
  if (t.hard) rows.push(<Row key="hard" icon="flag" label={s.deadline} tone="text-error"><DateLine d={t.hard} now={now} /></Row>);
  if (t.autoAt) rows.push(<Row key="auto" icon="hourglass" label={s.auto}><DateLine d={t.autoAt} now={now} /></Row>);
  if (t.expectFrom && t.expectTo) rows.push(<Row key="exp" icon="hourglass" label={s.expected}>{`${short(t.expectFrom)} – ${short(t.expectTo)}`}</Row>);
  if (t.failAt && !ne.done && ne.status !== 'failed') rows.push(<Row key="fail" icon="dangerous" label={s.failsAt} tone="text-error">{full({ date: t.failAt, dateOnly: false })}</Row>);
  if (ne.done && t.validUntil) rows.push(<Row key="valid" icon="checkCircle" label={t.validityExpired ? m.status.failed : s.validity} tone={t.validityExpired ? 'text-error' : undefined}>{full(t.validUntil)}</Row>);
  if (ne.record.doneAt && ne.done) rows.push(<Row key="done" icon="checkCircle" label={m.status.done}>{full({ date: new Date(ne.record.doneAt), dateOnly: false })}</Row>);
  return rows.length ? (
    <section className="sheet-section" aria-label={s.dates}>
      {rows}
    </section>
  ) : null;
}

/**
 * The checklist of a step (APP_CHECKLIST): every item can be ticked while the step is not done; an
 * item with sub-items is done when all of them are, and ticking it ticks them all. A done step keeps
 * its list as it is (unchecking the step first).
 */
function Checklist({ node, ne, busy }: { node: PlanNode; ne: NodeEval; busy: boolean }) {
  const { m } = useI18n();
  const done = new Set(ne.record.checklist ?? []);
  const locked = ne.done || ne.status === 'excluded' || ne.status === 'cancelled';
  const isDone = (i: ChecklistItem): boolean => (i.items.length ? checklistLeaves(i.items).every((l) => done.has(l)) : done.has(i.id));
  const partial = (i: ChecklistItem): boolean => i.items.length > 0 && !isDone(i) && checklistLeaves(i.items).some((l) => done.has(l));
  const render = (items: readonly ChecklistItem[], depth: number): ReactNode => (
    <ul className={`checklist depth-${depth}`}>
      {items.map((i) => {
        const on = isDone(i);
        return (
          <li key={i.id}>
            <label className={`check-row checklist-row ${on ? 'is-done' : ''}`}>
              <input
                type="checkbox"
                checked={on}
                ref={(el) => {
                  if (el) el.indeterminate = partial(i);
                }}
                disabled={busy || locked}
                onChange={(e) => void tickItem(node.id, i.id, e.target.checked)}
              />
              <span className="checklist-text">{i.text}</span>
            </label>
            {i.items.length > 0 && render(i.items, depth + 1)}
          </li>
        );
      })}
    </ul>
  );
  const c = ne.checklist;
  return (
    <section className="sheet-section checklist-box" aria-label={m.checklist.title}>
      <h3 className="sheet-section-title">
        {m.checklist.title}
        {c && <span className="checklist-count">{m.checklist.count({ done: c.done, total: c.total })}</span>}
      </h3>
      {c && <progress className="checklist-progress" max={c.total} value={c.done} aria-hidden="true" />}
      {render(node.checklist ?? [], 0)}
      {locked && ne.done && <p className="field-hint">{m.checklist.lockedHint}</p>}
    </section>
  );
}

function DecisionActions({ ev, node, ne }: { ev: Evaluation; node: PlanNode; ne: NodeEval }) {
  const { m, locale } = useI18n();
  const text = decisionMessages(locale);
  const busy = useStore((st) => !!st.busy[node.uid]);
  const readOnly = useStore((st) => !!st.share);
  const [draft, setDraft] = useState<string[]>([]);
  const options = ev.options[node.id] ?? [];
  const confirmed = decisionStateOf(ne.record).confirmed;
  const closed = confirmed.length > 0;
  const detour = closed && confirmed.every((label) => options.find((option) => option.label === label)?.exception);
  const many = node.decisionMode === 'many';
  const available = !readOnly && !closed && ne.status === 'available';
  const selection = options.filter((option) => !option.disabled && draft.includes(option.label)).map((option) => option.label);

  useEffect(() => {
    setDraft((previous) => {
      const next = closed ? [] : previous.filter((label) => !options.some((option) => option.label === label && option.discarded));
      return previous.length === next.length ? previous : next;
    });
  }, [closed, options]);

  const toggleOption = (option: string) => setDraft((previous) => previous.includes(option)
    ? previous.filter((label) => label !== option)
    : many ? [...previous, option] : [option]);

  return (
    <div className="option-list" role="group" aria-label={m.sheet.options}>
      {available && <p className="field-hint">{many ? text.pickMany : text.pickOne}</p>}
      {options.map((option) => {
        const chosen = confirmed.includes(option.label);
        const pending = selection.includes(option.label) && !closed;
        const status = chosen ? text.confirmed : option.discarded ? text.discarded : pending ? text.provisional : closed && !detour ? text.unselected : text.pending;
        return (
          <div key={option.label} className="decision-option">
            <button type="button" aria-pressed={chosen || pending} disabled={!available || option.disabled || busy} className={`btn ${chosen || pending ? 'btn-filled' : 'btn-outlined'} option-btn`} onClick={() => toggleOption(option.label)}>
              <Icon name={chosen || pending ? 'checkCircle' : 'radio'} />
              <span className="flex-1">
                {option.label}
                <small>{status}</small>
                {option.exception && <small>{m.sheet.detour}</small>}
                {option.note && <small>{option.note}</small>}
                {option.hard && <small>{option.expired ? m.sheet.expired : m.sheet.expires({ date: option.hard.dateOnly ? toISODate(option.hard.date) : option.hard.date.toISOString() })}</small>}
              </span>
            </button>
            {available && (option.discarded || !option.disabled) && (
              <IconButton
                icon={option.discarded ? 'undo' : 'block'}
                label={option.discarded ? text.restore(option.label) : text.discard(option.label)}
                disabled={busy}
                onClick={() => void runIntent({ type: option.discarded ? 'restore-option' : 'discard-option', nodeId: node.id, option: option.label })}
              />
            )}
          </div>
        );
      })}
      {available && options.every((option) => option.disabled) && options.some((option) => option.discarded && !option.expired) && <p className="field-hint" role="status">{text.noChoices}</p>}
      {available && (
        <button type="button" className="btn btn-filled w-full" disabled={busy || !selection.length} onClick={() => void (many ? runIntent({ type: 'decide', nodeId: node.id, options: selection }) : choose(node.id, selection[0]!))}>
          <Icon name="check" /> {text.confirm}
        </button>
      )}
      {closed && !readOnly && (
        <button type="button" className="btn btn-tonal w-full" disabled={busy} onClick={() => void choose(node.id, null)}>
          <Icon name="undo" /> {text.reopen}
        </button>
      )}
    </div>
  );
}

function Actions({ node, ne }: { node: PlanNode; ne: NodeEval }) {
  const { m, locale } = useI18n();
  const busy = useStore((st) => !!st.busy[node.uid]);
  const connected = useStore((st) => st.conn === 'live');
  const [day, setDay] = useState((ne.record.value ?? '').slice(0, 10));
  const [time, setTime] = useState((ne.record.value ?? '').slice(11, 16));
  const lateOk = ne.status === 'failed' && ne.ready && (ne.failedBy === 'late' || ne.failedBy === 'deadline');
  const out: ReactNode[] = [];
  if (node.checkable) {
    // A checklist with items left keeps the step from being completed (APP_CHECKLIST)
    const listLeft = ne.checklist ? ne.checklist.total - ne.checklist.done : 0;
    const done = ne.done || ne.record.checked;
    const can = (ne.status === 'available' || done || lateOk) && (done || listLeft === 0);
    if (node.checklist?.length) out.push(<Checklist key="list" node={node} ne={ne} busy={busy} />);
    out.push(
      <button key="check" type="button" className={`btn ${done ? 'btn-tonal' : 'btn-filled'} w-full`} disabled={!can || busy} aria-busy={busy || undefined} aria-describedby={listLeft && !done ? `left-${node.uid}` : undefined} onClick={() => void toggle(node.id)}>
        {busy ? <Busy /> : <Icon name={done ? 'undo' : 'check'} />}
        {busy ? m.topbar.saving : done ? m.sheet.uncheck : lateOk ? m.sheet.checkLate : m.sheet.check}
      </button>,
    );
    if (!can && connected && (ne.timing.notYet || ne.blockReason?.kind === 'manual' || ne.blockReason?.kind === 'condition'))
      out.push(<button key="correct" type="button" className="btn btn-tonal" disabled={busy}
        onClick={() => openDialog({ kind: 'correction', uid: node.uid, target: 'done' })}>{correctionMessages(locale).title}</button>);
    if (ne.record.timerPaused)
      out.push(<button key="resume" type="button" className="btn btn-tonal" disabled={busy || !connected}
        onClick={() => void runIntent({ type: 'phase', nodeId: node.id, phase: null })}>{correctionMessages(locale).resume}</button>);
    if (node.restarts === node.id && (ne.status === 'available' || (ne.failedBy === 'manual' && ne.ready && !ne.timing.notYet)))
      out.push(<button key="retry" type="button" className="btn btn-tonal" disabled={busy}
        onClick={() => void runIntent({ type: 'retry', nodeId: node.id })}>{m.common.retry}</button>);
    if (listLeft > 0 && !ne.record.checked)
      out.push(
        <p key="left" id={`left-${node.uid}`} className="field-hint">
          {m.checklist.left({ n: listLeft })}
        </p>,
      );
  }
  if (node.input) {
    out.push(
      <form
        key="input"
        className="input-form"
        onSubmit={(e) => {
          e.preventDefault();
          void setValue(node.id, day ? (time ? `${day} ${time}` : day) : null);
        }}
      >
        <p className="field-label">
          {node.input.label}
          {node.input.required ? ` (${m.common.required})` : ''}
        </p>
        <div className="input-row">
          <label className="field-box">
            <span className="sr-only">{m.editor.date}</span>
            <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
          <label className="field-box">
            <span className="sr-only">{m.editor.time}</span>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
          <button type="submit" className="btn btn-tonal" disabled={busy}>
            {m.common.save}
          </button>
        </div>
      </form>,
    );
  }
  return out.length ? <div className="stack-sm">{out}</div> : null;
}

function AttemptHistory({ uid, iteration }: { uid: string; iteration: number }) {
  const { m, fmt } = useI18n();
  const version = useStore((s) => s.nodes[uid]?.version ?? 0);
  const connected = useStore((s) => s.conn === 'live');
  const [expanded, setExpanded] = useState(false);
  const [records, setRecords] = useState<StepAttempts['entries'] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!expanded || !connected) return;
    let active = true;
    setProblem(null);
    void api.stepAttempts(uid).then(({ entries }) => { if (active) setRecords(entries); })
      .catch((error: unknown) => { if (active) setProblem(errorText(error)); });
    return () => { active = false; };
  }, [uid, version, expanded, connected]);
  return <details className="sheet-section" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{m.sheet.history} · {m.diagram.attempt({ n: iteration + 1 })}</summary>
    {expanded && !connected && <p>{m.common.offline}</p>}
    {expanded && problem && <p role="alert">{problem}</p>}
    {expanded && records && <ol className="req-list">{records.map((entry, index) => <li key={index}>
      {m.diagram.attempt({ n: entry.attempt })} · {entry.outcome === 'done' ? m.status.done : m.common.retry} ·
      {entry.startedAt && <> <time dateTime={entry.startedAt}>{fmt.dateTime(entry.startedAt)}</time> →</>} <time dateTime={entry.endedAt}>{fmt.dateTime(entry.endedAt)}</time>
    </li>)}</ol>}
  </details>;
}

/**
 * Sheet of a step: status, countdowns, actions, dates, requirements, details and files. On large
 * screens it is docked in the side bar (left); on phones it is a sheet from the bottom.
 */
export function NodeSheet({ plan, ev, docked = false }: { plan: CompiledPlan; ev: Evaluation; docked?: boolean }) {
  const { m, locale, fmt } = useI18n();
  const selected = useStore((st) => st.selected);
  const open = useStore((st) => st.sheetOpen);
  const view = useStore((st) => st.device.view);
  const from = useStore((st) => st.sheetFrom);
  const node = selected ? plan.nodes[selected] : undefined;
  const ne = selected ? ev.nodes[selected] : undefined;
  if (!open || !node || !ne || node.kind === 'start') return null;
  const lane = plan.lanes.find((l) => l.id === node.lane);
  const reqRows = explainReq(plan, ev, node.req);
  const isRoot = ne.status === 'failed' && (ne.failedBy === 'late' || ne.failedBy === 'deadline');
  const names = (ids: readonly string[]) => ids.map((id) => plan.nodes[id]?.title ?? id).join(', ');
  const s = m.sheet;
  const goal = !!lane && lane.objective === node.id;
  const schedule = v8Messages(locale).schedule;
  const balances = node.funds ? fundsBalances(node.funds) : null;

  const body = (
    <section aria-label={node.title} style={cssVars({ lc: laneVar(node.lane) })} className={`node-sheet ${docked ? 'node-sheet-docked' : 'node-sheet-compact'} ${goal ? 'is-goal' : ''}`}>
      {!docked && <span className="sheet-grip" aria-hidden="true" />}
      <div className="sheet-head">
        {from && <IconButton icon="chevronLeft" label={s.backToList} onClick={backToList} className="sheet-back" />}
        <div className="min-w-0 flex-1">
          <p className="sheet-kicker">
            {lane && !lane.synthetic && <span className="line-badge">{lane.id.slice(0, 6)}</span>}
            {goal ? s.goal : m.kinds[node.kind]}
            {lane && !lane.synthetic ? ` · ${lane.name}` : ''}
          </p>
          <h2 className="sheet-title">{node.title}</h2>
        </div>
        <IconButton icon="edit" label={s.edit} onClick={() => openEditor({ kind: 'step', uid: node.uid })} />
        <IconButton icon="close" label={s.close} onClick={closeSheet} />
      </div>
      <div className="sheet-body scroll-area">
        <p className={`sheet-status ${ne.status === 'failed' ? 'text-error' : ''}`}>
          <Icon name={statusIcon(node.kind, ne)} />
          <span>
            <strong>{eventLabels(locale)[classifyEvent(ne)]}</strong> · {statusLine(plan, node, ne, ev)}
          </span>
        </p>
        {/* Done from the list of activities: back to it, where it was (APP_VOLVER) */}
        {from && ne.done && (
          <button type="button" className="btn btn-tonal self-start sheet-back-list" onClick={backToList}>
            <Icon name="chevronLeft" />
            {s.backToList}
          </button>
        )}

        {ne.impossible && (
          <div role="alert" className="callout callout-error">
            <Icon name="dangerous" />
            <div>
              <p className="text-strong">{m.status.impossible}</p>
              <p>{s.impossible({ earliest: ne.impossible.earliest, limit: ne.impossible.limit, cause: ne.impossible.cause ? (plan.nodes[ne.impossible.cause]?.title ?? ne.impossible.cause) : '' })}</p>
            </div>
          </div>
        )}
        {ne.risk && (
          <div className="callout callout-warn">
            <Icon name="warning" />
            <div>
              <p className="text-strong">{m.status.risk}</p>
              <p>{s.risk({ from: ne.risk.from, to: ne.risk.to, until: ne.risk.until, steps: names(ne.risk.affects) })}</p>
            </div>
          </div>
        )}
        {ne.atRiskBy.length > 0 && !ne.risk && <p className="callout callout-warn">{s.atRiskBy({ steps: names(ne.atRiskBy) })}</p>}
        {ne.status === 'failed' && (
          <div className="callout callout-outline">
            <div className="stack-sm">
              <p className="text-strong">{s.failure}</p>
              {isRoot ? (
                <p>{ne.failedBy === 'deadline' ? s.failedDeadline : s.failedLate}</p>
              ) : (
                <p>
                  {m.chips.failedUpstream}:{' '}
                  {ne.failRoots.map((id, i) => (
                    <span key={id}>
                      {i > 0 && ', '}
                      <button type="button" className="link-btn" onClick={() => openNode(id, { sheet: true })}>
                        {plan.nodes[id]?.title ?? id}
                      </button>
                    </span>
                  ))}
                </p>
              )}
              <button type="button" className="btn btn-tonal btn-sm self-start" onClick={() => void acknowledgeFailure(node.id, !ne.failAcknowledged)}>
                <Icon name={ne.failAcknowledged ? 'report' : 'check'} />
                {ne.failAcknowledged ? s.unaccept : s.acceptFailure}
              </button>
              {!ne.failAcknowledged && <p className="field-hint">{s.acceptHint}</p>}
            </div>
          </div>
        )}

        {ne.quantity && <div className="stack-sm">
          <p className="text-strong">{schedule.quantity} · {fmt.percent(ne.quantity.percent / 100)}</p>
          <progress aria-label={schedule.quantity} value={ne.quantity.percent} max={100} />
          <p>{ne.quantity.collected} / {ne.quantity.target} {ne.quantity.unit}</p>
        </div>}
        {balances && node.funds && <dl className="stack-sm">
          {(['free', 'reserved', 'paid'] as const).map((field) => <div key={field}>
            <dt className="field-label">{schedule[field]}</dt><dd>{formatAmount(balances[field])} {node.funds?.currency}</dd>
          </div>)}
        </dl>}
        {ne.goal && <div className="stack-sm">
          <p className="text-strong">{schedule.successes} · {fmt.number(ne.goal.successes)} / {fmt.number(ne.goal.required)}</p>
          <p>{schedule.remaining} · {fmt.number(ne.goal.remaining)} · {schedule.missing} · {fmt.number(ne.goal.missing)}</p>
          {ne.goal.closed && <p>{schedule.periodClosed}</p>}
        </div>}
        <StepTimers ne={ne} now={ev.now} />
        <GroupNavigation plan={plan} ev={ev} node={node} />
        <Connections key={node.uid} plan={plan} node={node} />
        {node.kind === 'decision' && <DecisionActions key={node.uid} ev={ev} node={node} ne={ne} />}
        <Actions key={`${node.uid}-${ne.record.updatedAt ?? ''}`} node={node} ne={ne} />
        {node.restarts === node.id && <AttemptHistory key={node.uid} uid={node.uid} iteration={ne.record.iteration} />}
        {ne.blockReason?.kind === 'manual' && (
          <Row icon="block" label={m.status.blocked} tone="text-error">
            {s.blockedManual({ reason: ne.blockReason.text })}
          </Row>
        )}
        {ne.blockReason && 'controllers' in ne.blockReason && (
          <Row icon="block" label={eventLabels(locale)[classifyEvent(ne)]} tone="text-warn">
            {ne.blockReason.controllers.map((id) => (
              <div key={id}>
                <button type="button" className="link-btn" onClick={() => openNode(id, { sheet: true })}>{plan.nodes[id]?.title ?? id}</button>
                {plan.nodes[id]?.gate?.reason && <span> · {plan.nodes[id]?.gate?.reason}</span>}
              </div>
            ))}
            {ne.blockReason.until && <span>{fmt.dateTime(ne.blockReason.until)}</span>}
          </Row>
        )}
        <Dates node={node} ne={ne} now={ev.now} />
        {!ne.done && (ne.status !== 'available' || ne.record.timerPaused) && <BlockerDetails key={node.uid} plan={plan} evaluation={ev} nodeId={node.id} />}

        {reqRows.length > 0 && (
          <section className="sheet-section" aria-label={s.requirements}>
            <h3 className="sheet-section-title">{s.requirements}</h3>
            <ul className="req-list">
              {reqRows.map((r, i) =>
                r.kind === 'atom' && r.id ? (
                  <li key={i} style={{ paddingInlineStart: `${r.depth * REQ_INDENT_REM}rem` }}>
                    <button type="button" className="req-row" onClick={() => openNode(r.id ?? '', { sheet: true })}>
                      <Icon name={r.sat ? 'checkCircle' : r.dead ? 'block' : 'radio'} className={r.sat ? 'text-done' : r.dead ? 'text-error' : 'text-muted'} />
                      <span className={r.dead ? 'line-through muted' : ''}>
                        {plan.nodes[r.id]?.title ?? r.id}
                        {r.option ? ` = “${r.option}”` : ''}
                      </span>
                    </button>
                  </li>
                ) : (
                  <li key={i} className="req-group" style={{ paddingInlineStart: `${r.depth * REQ_INDENT_REM}rem` }}>
                    {r.kind === 'all' ? s.allOf : r.kind === 'any' ? s.anyOf : s.notOf}
                  </li>
                ),
              )}
            </ul>
          </section>
        )}

        {node.description && <Markdown text={node.description} className="sheet-description" />}
        {node.tags.length > 0 && (
          <div className="chip-row" aria-label={s.tags}>
            {node.tags.map((tag) => (
              <span key={tag} className="tag tag-soft">
                <Icon name="label" />
                {tag}
              </span>
            ))}
          </div>
        )}
        {node.address && (
          <Row icon="locationOn" label={s.address}>
            <a className="link" href={mapHref(node.address)} target="_blank" rel="noopener noreferrer">
              {node.address} <span className="sr-only">{m.a11y.newWindow}</span>
            </a>
          </Row>
        )}
        {node.links.length > 0 && (
          <Row icon="link" label={s.links}>
            <ul>
              {node.links.map((l, i) => {
                const href = safeHref(l.url);
                return (
                  <li key={i}>
                    {href ? (
                      <a className="link" href={href} target="_blank" rel="noopener noreferrer">
                        {l.label || l.url}
                        <Icon name="openInNew" className="icon-inline" />
                        <span className="sr-only">{m.a11y.newWindow}</span>
                      </a>
                    ) : (
                      <span>{l.label || l.url}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </Row>
        )}
        {node.contacts.length > 0 && (
          <Row icon="call" label={s.contacts}>
            <ul>
              {node.contacts.map((c, i) => {
                const href = contactHref(c);
                return (
                  <li key={i}>
                    {href ? (
                      <a className="link" href={href}>
                        {c}
                      </a>
                    ) : (
                      c
                    )}
                  </li>
                );
              })}
            </ul>
          </Row>
        )}
        <section className="sheet-section" aria-label={s.attachments}>
          <h3 className="sheet-section-title">{s.attachments}</h3>
          <AttachmentList owner={node.uid} ownerKind="step" title={node.title} />
        </section>
        <div className="sheet-foot">
          {view !== 'diagram' && (
            <button type="button" className="btn btn-outlined btn-sm" onClick={() => showOnDiagram(node.id)}>
              <Icon name="route" />
              {m.nav.diagram}
            </button>
          )}
          <button type="button" className="btn btn-text btn-sm text-error" onClick={() => openDialog({ kind: 'deleteStep', uid: node.uid })}>
            <Icon name="del" />
            {s.delete}
          </button>
        </div>
      </div>
    </section>
  );
  if (docked) return body;
  return (
    <div className="sheet-layer" role="presentation">
      <div
        className="sheet-backdrop"
        onClick={() => {
          if (performance.now() - sheetOpenedAt > UI_TIMING.ghostClickMs) closeSheet();
        }}
        aria-hidden="true"
      />
      {body}
    </div>
  );
}
