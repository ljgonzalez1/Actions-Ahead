import { explainBlockers, type BlockerAnalysis, type BlockerKind, type CompiledPlan, type Evaluation } from '@plan/core';
import { correctionMessages, decisionMessages, v8Messages } from '@plan/i18n';
import { useState } from 'react';
import { useI18n } from '../../i18n/index.ts';
import { openNode } from '../../app/ui.ts';

export function BlockerList({ plan, analysis, navigate }: { plan: CompiledPlan; analysis: BlockerAnalysis; navigate: (key: string) => void }) {
  const { m, locale, fmt } = useI18n();
  const copy = correctionMessages(locale);
  const { schedule } = v8Messages(locale);
  const labels: Record<BlockerKind, string> = {
    pending: m.status.locked, cancelled: m.status.cancelled, excluded: m.status.excluded,
    discarded: decisionMessages(locale).discarded, 'expired-option': m.sheet.expired,
    failed: m.status.failed, deadline: m.sheet.deadline, late: m.status.late,
    manual: m.status.blocked, condition: m.status.blocked,
    event: copy.event, exclusive: copy.exclusive, 'gate-conflict': copy.overlap,
    'not-before': m.sheet.notBefore, timer: copy.timer, 'timer-paused': copy.resume,
    amount: schedule.thresholds, quantity: schedule.quantity, goal: schedule.successes,
    input: m.sheet.inputHelp, checklist: m.checklist.title, invalid: m.common.unknownError, cycle: m.status.impossible,
  };
  const link = (key: string) => <button type="button" className="link-btn" onClick={() => navigate(key)}>{plan.nodes[key]?.title ?? key}</button>;
  return <div className="stack-sm">
    <ol className="req-list">
      {analysis.causes.map((cause, index) => <li key={index} className="stack-sm">
        <small>{copy.stage} {fmt.number(cause.stage + 1)}{cause.alternative ? ` · ${m.sheet.anyOf}` : ''}</small>
        <span>{link(cause.nodeId)}{cause.option ? ` · ${cause.option}` : ''} · {labels[cause.kind]}{cause.text ? ` · ${cause.text}` : ''}</span>
        {cause.path.length > 2 && <small>{cause.path.map((key) => plan.nodes[key]?.title ?? key).join(' → ')}</small>}
        {cause.at && <time dateTime={cause.at}>{fmt.dateTime(cause.at)} · {cause.at}</time>}
        {!!cause.controllers?.length && <ul>{cause.controllers.map((key) => <li key={key}>{link(key)}</li>)}</ul>}
      </li>)}
    </ol>
    {analysis.truncated && <p className="field-hint">{copy.moreCauses}</p>}
  </div>;
}

export function BlockerDetails({ plan, evaluation, nodeId }: { plan: CompiledPlan; evaluation: Evaluation; nodeId: string }) {
  const { locale } = useI18n();
  const [expanded, setExpanded] = useState(false);
  return <details className="sheet-section" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>{correctionMessages(locale).blockers}</summary>
    {expanded && <BlockerList plan={plan} analysis={explainBlockers(plan, evaluation, nodeId)} navigate={(key) => openNode(key, { sheet: true, reveal: true })} />}
  </details>;
}
