import type { Issue } from '@plan/core';
import { groupMessages } from '@plan/i18n';
import { detachChanges, type DetachChange } from '@plan/core/edit';
import { useMemo, useState } from 'react';
import { applyEdit } from '../../app/editing.ts';
import { usePlan } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { clearSelection, closeDialog, closeEditor } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Busy } from '../ui/Lottie.tsx';
import { SelectField } from '../ui/Field.tsx';
import { Modal } from '../ui/Modal.tsx';
import { IssueList } from './IssueList.tsx';

/**
 * Every change that deleting a step makes elsewhere, so the plan stays valid (APP_BORRAR_CONEXIONES):
 * the requirements, conditions, suggestions, loops, notes and goals that point to it, and the dates
 * counted from it. They are listed before deleting, and applied with it.
 */
function DetachList({ changes }: { changes: DetachChange[] }) {
  const { m, locale } = useI18n();
  const plan = usePlan();
  const d = m.editor.detach;
  const nameOf = (key: string) => plan?.nodes[key]?.title ?? plan?.lanes.find((l) => l.id === key)?.name ?? key;
  const sentence = (c: DetachChange): string => {
    if (c.owner === 'plan') return d.planGoal;
    if (c.owner === 'timeline') return c.what === 'date' ? d.timelineDate : d.timelineStep;
    const step = nameOf(c.owner);
    switch (c.what) {
      case 'requires':
        return d.requires({ step });
      case 'blocked_if':
        return d.blockedIf({ step });
      case 'suggested':
        return d.suggested({ step });
      case 'restarts':
        return d.restarts({ step });
      case 'annotates':
        return d.annotates({ step });
      case 'goal':
        return d.goal({ line: step });
      case 'group':
        return groupMessages(locale).detach(step);
      case 'date':
        return d.date({ step, field: m.fieldName(c.field ?? 'date') });
    }
  };
  const lines = [...new Set(changes.map(sentence))];
  if (!lines.length) return null;
  return (
    <div className="callout callout-warn" role="note">
      <div className="stack-tight">
        <p className="text-strong">{d.title}</p>
        <ul className="detach-list">
          {lines.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function DeleteStepDialog({ uid }: { uid: string }) {
  const { m } = useI18n();
  const plan = usePlan();
  const doc = useStore((s) => s.data?.document ?? null);
  const key = plan?.uidToId[uid];
  const node = key ? plan?.nodes[key] : undefined;
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  // The key in the document (a repeated step is deleted with its series)
  const docKey = useMemo(() => doc?.lines.flatMap((l) => l.steps).find((st) => st.uid === uid)?.id ?? null, [doc, uid]);
  const changes = useMemo(() => (doc && docKey ? detachChanges(doc, docKey) : []), [doc, docKey]);

  if (!node) return null;
  const run = async () => {
    setBusy(true);
    const r = await applyEdit([{ op: 'step.delete', uid, detach: changes.length > 0 }], m.editor.deleted);
    setBusy(false);
    if (r.ok) {
      closeDialog();
      closeEditor();
      clearSelection();
    } else setIssues(r.issues);
  };
  return (
    <Modal
      title={m.editor.deleteStep({ title: node.title })}
      icon="del"
      tone="danger"
      onClose={closeDialog}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={closeDialog} disabled={busy} data-autofocus>
            {m.common.cancel}
          </button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void run()}>
            {busy && <Busy />}
            {changes.length ? m.editor.removeLinks : m.common.delete}
          </button>
        </>
      }
    >
      <div className="stack">
        <p>{m.editor.deleteStepHint}</p>
        <DetachList changes={changes} />
        {issues.length > 0 && <IssueList issues={issues} />}
      </div>
    </Modal>
  );
}

export function DeleteLineDialog({ uid }: { uid: string }) {
  const { m } = useI18n();
  const plan = usePlan();
  const lane = plan?.lanes.find((l) => l.uid === uid);
  const others = (plan?.lanes ?? []).filter((l) => !l.synthetic && l.uid !== uid);
  const steps = useStore((s) => s.data?.document.lines.find((l) => l.uid === uid)?.steps.length ?? 0);
  const [mode, setMode] = useState<'move' | 'delete'>(others.length && steps ? 'move' : 'delete');
  const [target, setTarget] = useState(others[0]?.uid ?? '');
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const doc = useStore((s) => s.data?.document ?? null);
  // Deleting the steps of the line: what points to them from the other lines changes too
  const changes = useMemo(() => {
    if (mode !== 'delete' || !doc) return [];
    const own = doc.lines.find((l) => l.uid === uid);
    if (!own) return [];
    const keys = new Set(own.steps.map((st) => st.id));
    return own.steps.flatMap((st) => detachChanges(doc, st.id)).filter((c) => !keys.has(c.owner) && c.owner !== own.id);
  }, [doc, uid, mode]);

  if (!lane) return null;
  const run = async () => {
    setBusy(true);
    const r = await applyEdit([{ op: 'line.delete', uid, steps: mode, ...(mode === 'move' ? { target } : {}), detach: changes.length > 0 }], m.editor.deleted);
    setBusy(false);
    if (r.ok) {
      closeDialog();
      closeEditor();
      clearSelection();
    } else setIssues(r.issues);
  };
  return (
    <Modal
      title={m.editor.deleteLine({ name: lane.name })}
      icon="del"
      tone="danger"
      onClose={closeDialog}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={closeDialog} disabled={busy} data-autofocus>
            {m.common.cancel}
          </button>
          <button type="button" className="btn btn-danger" disabled={busy || (mode === 'move' && !target)} onClick={() => void run()}>
            {busy && <Busy />}
            {changes.length ? m.editor.removeLinks : m.common.delete}
          </button>
        </>
      }
    >
      <div className="stack">
        {steps > 0 && (
          <fieldset className="radio-group">
            <legend className="field-label">{m.editor.stepsCount({ n: steps })}</legend>
            {others.length > 0 && (
              <label className="radio-row">
                <input type="radio" name="line-delete" checked={mode === 'move'} onChange={() => setMode('move')} />
                {m.editor.moveStepsTo}
              </label>
            )}
            {mode === 'move' && others.length > 0 && (
              <SelectField label={m.editor.moveStepsTo} value={target} onChange={setTarget} options={others.map((l) => ({ value: l.uid, label: l.name }))} />
            )}
            <label className="radio-row">
              <input type="radio" name="line-delete" checked={mode === 'delete'} onChange={() => setMode('delete')} />
              {m.editor.deleteSteps}
            </label>
          </fieldset>
        )}
        <DetachList changes={changes} />
        {issues.length > 0 && <IssueList issues={issues} />}
      </div>
    </Modal>
  );
}
