import type { EventCategory } from '@plan/config';
import { classifyNode, explainBlock, type CompiledPlan, type Evaluation, type PlanNode } from '@plan/core';
import { useMemo, useState } from 'react';
import { linesByKey, stateByKey } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { dayTime } from '../../lib/format.ts';
import type { IconName } from '../../lib/icons.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { BlockExplanationView } from './BlockExplanation.tsx';
import { getStepCommandNote, requestStepCommand, useStepCommandNotes } from './stepCommandRunner.ts';
import { listStepCommands } from './stepCommands.ts';

const CATEGORY_ICONS: Record<EventCategory, IconName> = {
  done: 'checkCircle',
  failed: 'dangerous',
  cancelled: 'cancel',
  off_route: 'callSplit',
  time_conflict: 'warning',
  doing: 'play',
  waiting: 'hourglass',
  todo: 'radio',
};

/**
 * AP2_HACIENDO_UI: the state of a step at a glance (doing, done, waiting… each with its own mark,
 * never confused), the commands that change it (the same as its menu) and what happened to the
 * last one (rejected by the server, saved only on this device). When the step cannot be done now,
 * «Why?» opens the explanation with the plan to unblock it (AP2_EXPLICAR_BLOQUEOS).
 */
export function StepState({ plan, ev, node }: { plan: CompiledPlan; ev: Evaluation; node: PlanNode }) {
  const { m } = useI18n();
  const x = m.areas.editor.state;
  const nodes = useStore((s) => s.nodes);
  const lines = useStore((s) => s.lines);
  const nowMs = useStore((s) => s.nowMs);
  const readOnly = useStore((s) => s.share !== null);
  const busy = useStore((s) => !!s.busy[node.uid]);
  const local = useStore((s) => s.offline.localUids[node.uid] === true);
  useStepCommandNotes();
  const [why, setWhy] = useState(false);
  const ne = ev.nodes[node.id];
  const commands = useMemo(() => (ne ? listStepCommands({ plan, ev, state: stateByKey(plan, nodes), lines: linesByKey(plan, lines), now: new Date(nowMs), id: node.id, readOnly, m }) : []), [plan, ev, nodes, lines, nowMs, node.id, readOnly, m, ne]);
  const explanation = useMemo(() => (ne && !ne.done && ne.status !== 'available' && ne.status !== 'excluded' ? explainBlock(plan, ev, node.id) : null), [plan, ev, node.id, ne]);
  if (!ne) return null;
  const category = classifyNode(plan, ev, node.id);
  const note = getStepCommandNote(node.uid);
  return (
    <section className="step-state" aria-label={x.label}>
      <div className="step-state-head">
        {category && (
          <span className={`state-badge is-${category}`}>
            <Icon name={CATEGORY_ICONS[category]} />
            {m.areas.core.categories[category]}
          </span>
        )}
        {ne.doing && ne.startedAt && <span className="muted small">{x.since({ when: dayTime(ne.startedAt) })}</span>}
        {busy && (
          <span className="muted small" role="status">
            <Busy /> {m.topbar.saving}
          </span>
        )}
        {local && !busy && <span className="sync-pending small">{x.pendingSync}</span>}
      </div>
      {commands.length > 0 && (
        <div className="step-state-actions" role="group" aria-label={x.commands}>
          {commands.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`btn btn-sm ${c.id === 'start' || c.id === 'force-start' ? 'btn-tonal' : c.danger ? 'btn-text text-error' : 'btn-outlined'}`}
              disabled={c.disabled || busy}
              aria-describedby={c.hint ? `cmd-${node.uid}-${c.id}` : undefined}
              onClick={() => requestStepCommand(node.id, c)}
            >
              <Icon name={c.icon} />
              {c.label}
              {c.hint && (
                <span id={`cmd-${node.uid}-${c.id}`} className="sr-only">
                  {c.hint}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      {commands.some((c) => c.disabled && c.hint) && (
        <ul className="step-state-hints">
          {commands
            .filter((c) => c.disabled && c.hint)
            .map((c) => (
              <li key={c.id} className="field-hint">
                <strong>{c.label}:</strong> {c.hint}
              </li>
            ))}
        </ul>
      )}
      {note && (
        <p className={`step-state-note ${note.kind === 'queued' ? 'is-queued' : 'is-error'}`} role="status">
          <Icon name={note.kind === 'queued' ? 'history' : 'error'} />
          {note.kind === 'queued' ? x.queued : note.text}
        </p>
      )}
      {explanation && explanation.rule && (
        <div className="step-state-why">
          <button type="button" className="btn btn-text btn-sm" aria-expanded={why} onClick={() => setWhy((v) => !v)}>
            <Icon name={why ? 'expandLess' : 'expandMore'} />
            {x.why}
          </button>
          {why && <BlockExplanationView plan={plan} explanation={explanation} />}
        </div>
      )}
    </section>
  );
}
