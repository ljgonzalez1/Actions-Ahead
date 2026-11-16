import type { CompiledPlan } from '@plan/core';
import { useEffect, useRef, useState } from 'react';
import { evaluationOf, planOf } from '../../app/plan.ts';
import { runIntent } from '../../app/progress.ts';
import { clearMultiSelection, completeInOrder, setSelection, useMultiSelection, type BulkOutcome, type BulkReport } from '../../app/selection.ts';
import { registerCommand } from '../../app/shortcuts.ts';
import { getState } from '../../app/store.ts';
import { showSnack } from '../../app/ui.ts';
import { currentUndoScope, pushUndo } from '../../app/undo.ts';
import { t, useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';

/**
 * Owner's request: the steps selected with Ctrl-click (⌘-click), desktop only. The bar says how many
 * there are and completes them together (Ctrl+Enter too); Escape or «Clear» deselects them. What
 * could not be completed is listed afterwards with the reason of each one, so nothing fails in
 * silence; the steps completed can be unchecked again with «Undo».
 */

/** The text of why a step was not completed */
export function outcomeText(m: ReturnType<typeof t>, o: BulkOutcome): string {
  const b = m.areas.diagram.bulk;
  if (o.code && o.result === 'failed') return m.intents[o.code](o.params ?? {});
  switch (o.reason) {
    case 'already-done':
      return b.alreadyDone;
    case 'needs-input':
      return b.needsInput;
    case 'late-confirm':
      return b.lateConfirm;
    case 'read-only':
      return b.readOnly;
    case 'not-confirmed':
      return b.notConfirmed;
    case 'missing':
      return b.missing;
    default:
      return b.notAttempted;
  }
}

let running = false;

/** Completes the selected steps (in the order of the plan, one request each, the normal checks) */
export async function completeSelected(ids: Iterable<string>, onReport: (r: BulkReport) => void): Promise<void> {
  if (running) return;
  running = true;
  const recordedIn = currentUndoScope();
  try {
    const report = await completeInOrder(ids, {
      current: () => {
        const s = getState();
        const plan = planOf(s);
        const ev = evaluationOf(s);
        return plan && ev ? { plan, ev, readOnly: s.share !== null } : null;
      },
      complete: (id) => runIntent({ type: 'check', nodeId: id }, { silent: true, quiet: true }),
    });
    const m = t().areas.diagram;
    if (report.done.length) {
      const done = [...report.done];
      pushUndo({
        label: m.undo.completedMany({ n: done.length }),
        steps: done,
        conflict: () => (done.every((id) => evaluationOf(getState())?.nodes[id]?.record.checked) ? null : m.undo.changedSince),
        undo: async () => {
          for (const id of [...done].reverse()) await runIntent({ type: 'uncheck', nodeId: id }, { quiet: true, silent: true });
          return done.every((id) => !evaluationOf(getState())?.nodes[id]?.record.checked);
        },
        redo: null,
      }, recordedIn);
    }
    if (!report.problems.length) {
      clearMultiSelection();
      showSnack(m.bulk.allDone({ n: report.done.length }));
    } else {
      // The ones that could not be completed stay selected, to retry them once fixed
      setSelection(report.problems.filter((p) => p.reason !== 'already-done').map((p) => p.id));
      onReport(report);
    }
  } finally {
    running = false;
  }
}

function Report({ plan, report, onClose }: { plan: CompiledPlan; report: BulkReport; onClose: () => void }) {
  const { m } = useI18n();
  const b = m.areas.diagram.bulk;
  return (
    <Modal
      title={b.reportTitle}
      icon="checklist"
      onClose={onClose}
      actions={
        <button type="button" className="btn btn-filled" onClick={onClose}>
          {m.common.close}
        </button>
      }
    >
      <div className="stack-sm">
        <p>{b.reportSummary({ done: report.done.length, skipped: report.problems.length })}</p>
        <ul className="bulk-report">
          {report.problems.map((p) => (
            <li key={p.id}>
              <Icon name={p.reason === 'already-done' ? 'checkCircle' : p.result === 'failed' ? 'error' : 'info'} />
              <span>
                <strong>{plan.nodes[p.id]?.title ?? p.id}</strong> — {outcomeText(m, p)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

export function SelectionBar({ plan, compact }: { plan: CompiledPlan; compact: boolean }) {
  const { m } = useI18n();
  const b = m.areas.diagram.bulk;
  const selected = useMultiSelection();
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<BulkReport | null>(null);
  const valid = [...selected].filter((id) => !!plan.nodes[id]);
  const run = async () => {
    if (busy || !valid.length) return;
    setBusy(true);
    try {
      await completeSelected(valid, setReport);
    } finally {
      setBusy(false);
    }
  };
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(
    () =>
      registerCommand({
        id: 'selection.complete',
        group: 'diagram',
        label: () => t().areas.diagram.bulk.complete,
        where: () => t().areas.diagram.bulk.where,
        alternative: () => t().areas.diagram.bulk.alternative,
        keys: ['Mod+Enter'],
        desktopOnly: true,
        available: () => (valid.length ? { ok: true } : { ok: false, reason: t().areas.diagram.bulk.noneSelected }),
        run: () => void runRef.current(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [valid.length, busy],
  );
  return (
    <>
      {!compact && valid.length > 0 && (
        <div className="selection-bar glass-strong" role="region" aria-label={b.region}>
          <span className="selection-count" aria-live="polite">
            {b.count({ n: valid.length })}
          </span>
          <button type="button" className="btn btn-filled btn-sm" onClick={() => void run()} disabled={busy} aria-busy={busy || undefined}>
            {busy ? <Busy /> : <Icon name="check" />}
            {b.complete}
          </button>
          <button type="button" className="btn btn-text btn-sm" onClick={() => clearMultiSelection()} disabled={busy}>
            <Icon name="close" />
            {b.clear}
          </button>
          <span className="selection-help small muted">{b.help}</span>
        </div>
      )}
      {report && <Report plan={plan} report={report} onClose={() => setReport(null)} />}
    </>
  );
}
