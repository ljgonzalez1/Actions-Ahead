import { PLAN_LIMITS } from '@plan/config';
import { newUid, type Issue } from '@plan/core';
import { describeReqDoc, planInsertOnEdge, type EditOp, type InsertEdge, type InsertErrorCode, type InsertProposal, type NewStep } from '@plan/core/edit';
import type { RequirementDoc } from '@plan/core/file';
import { useEffect, useMemo, useRef, useState } from 'react';
import { applyEdit, checkEdit } from '../../app/editing.ts';
import { sendEdit } from '../../app/edits.ts';
import { navigateToUid } from '../../app/navigate.ts';
import { planOf } from '../../app/plan.ts';
import { registerSaveTarget } from '../../app/shortcuts.ts';
import { getState, useStore } from '../../app/store.ts';
import { openDialog } from '../../app/ui.ts';
import { currentUndoScope, pushUndo } from '../../app/undo.ts';
import { t, useI18n } from '../../i18n/index.ts';
import { cleanLine, cleanList } from '../../lib/sanitize.ts';
import { IssueList } from '../dialogs/IssueList.tsx';
import { SelectField, TextArea, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';

/**
 * REQ_INSERT_NODE, REQ_MENU_LINE, REQ_MENU_BACKGROUND: creating a step from the diagram, quickly.
 *  · On a connection A → B («Add a node here»): the new step takes A's part of B's requirement (A,
 *    or A=«option»), and B gets the new step in place of that reference only. The dialog shows the
 *    proposal — B's requirement before and after — before anything is saved.
 *  · On the space of a line or on the background: the line under the pointer comes chosen (it is
 *    asked when the place is ambiguous), and the step above the pointer is proposed as its
 *    requirement, shown before saving and easy to untick.
 * Kinds: the usual ones plus an event (a step with a date). Everything is one edit (all or nothing,
 * checked with the same rules as the server); a refusal keeps the form with the field to fix. Once
 * saved, the person is taken to the new step (REQ_NAVIGATE_ON_CREATE) and the change can be undone.
 */

/** Insert: the connection by its ends (keys), so a new revision meanwhile is detected, not misapplied */
export type QuickCreateTarget = { mode: 'insert'; edge: InsertEdge } | { mode: 'create'; lane: string | null; after: string | null };

type Kind = 'task' | 'event' | 'decision' | 'wait' | 'milestone' | 'document' | 'note';
const KINDS: readonly Kind[] = ['task', 'event', 'decision', 'wait', 'milestone', 'document', 'note'];

interface Form {
  title: string;
  kind: Kind;
  options: string;
  day: string;
  time: string;
  line: string;
  /** Create mode: require the step proposed above */
  after: boolean;
}

/** The fields of the new step from the form (sanitized, only what was given) */
export function stepOf(form: Form): NewStep {
  const title = cleanLine(form.title, PLAN_LIMITS.title);
  const step: NewStep = { title };
  if (form.kind === 'event') {
    if (form.day) step.date = form.time ? `${form.day} ${form.time}` : form.day;
  } else if (form.kind !== 'task') step.type = form.kind;
  if (form.kind === 'decision') step.options = cleanList(form.options.replace(/\n/g, ','), PLAN_LIMITS.option, PLAN_LIMITS.options);
  return step;
}

const insertError = (m: ReturnType<typeof useI18n>['m'], code: InsertErrorCode): string => m.areas.diagram.insert.errors[code];

export function QuickCreate({ target, onClose }: { target: QuickCreateTarget; onClose: () => void }) {
  const { m } = useI18n();
  const q = m.areas.diagram.insert;
  const plan = useStore((s) => planOf(s));
  const doc = useStore((s) => s.data?.document ?? null);
  const lanes = useMemo(() => (plan?.lanes ?? []).filter((l) => !l.synthetic && !l.archived), [plan]);
  const edge = target.mode === 'insert' ? target.edge : undefined;
  const from = edge ? plan?.nodes[edge.from] : undefined;
  const to = edge ? plan?.nodes[edge.to] : undefined;
  const initialLine = (() => {
    if (target.mode === 'insert') return lanes.find((l) => l.id === (to?.lane ?? from?.lane))?.uid ?? lanes[0]?.uid ?? '';
    return lanes.find((l) => l.id === target.lane)?.uid ?? '';
  })();
  const [form, setForm] = useState<Form>({ title: '', kind: 'task', options: '', day: '', time: '', line: initialLine, after: target.mode === 'create' && !!target.after });
  const [issues, setIssues] = useState<Issue[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const uid = useRef(newUid()).current;
  const formRef = useRef<HTMLFormElement>(null);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const title = (key: string) => plan?.nodes[key]?.title ?? key;

  /** The operations of the form now, or why there are none */
  const build = (): { ops: EditOp[]; proposal: InsertProposal | null } | { error: string } => {
    if (!plan || !doc) return { error: q.errors['step-missing'] };
    const step = stepOf(form);
    if (!step.title) return { error: q.errors['title-empty'] };
    if (!form.line) return { error: q.chooseLine };
    if (form.kind === 'decision' && (step.options?.length ?? 0) < 2) return { error: q.twoOptions };
    if (target.mode === 'insert') {
      if (!edge) return { error: q.errors['step-missing'] };
      const r = planInsertOnEdge(doc, { edge, line: form.line, step, uid });
      return r.ok ? { ops: r.ops, proposal: r } : { error: insertError(m, r.code) };
    }
    const after = target.after && form.after ? plan.nodes[target.after] : undefined;
    const withReq: NewStep = after ? { ...step, requires: after.id } : step;
    return { ops: [{ op: 'step.create', uid, line: form.line, step: withReq }], proposal: null };
  };
  const built = build();
  const proposal = 'ops' in built ? built.proposal : null;

  // The plan rules on what would be sent, while the person writes (the server checks again)
  const opsKey = 'ops' in built ? JSON.stringify(built.ops) : '';
  useEffect(() => {
    if (!('ops' in built)) {
      setIssues([]);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      void checkEdit(built.ops).then((list) => alive && setIssues(list));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opsKey]);
  const blocking = issues.filter((i) => i.severity === 'error');

  const save = async (): Promise<void> => {
    if (busy) return;
    const b = build();
    if ('error' in b) {
      setError(b.error);
      return;
    }
    setError(null);
    setBusy(true);
    const recordedIn = currentUndoScope();
    try {
      const r = await applyEdit(b.ops);
      if (!r.ok) {
        setIssues(r.issues);
        if (!r.issues.length) setError(q.notSaved);
        return;
      }
      const created = r.uidMap[uid] ?? uid;
      const name = cleanLine(form.title, PLAN_LIMITS.title);
      const p = b.proposal;
      pushUndo({
        label: m.areas.diagram.undo.created({ title: name }),
        steps: [p && to ? to.id : (planOf(getState())?.uidToId[created] ?? '')],
        conflict: () => conflictOf(created, p, to?.uid ?? null) ?? null,
        undo: async () => (await sendEdit(undoOps(created, p, to?.uid ?? null))).ok,
        redo: null,
      }, recordedIn);
      onClose();
      navigateToUid(created, { sheet: true });
    } finally {
      setBusy(false);
    }
  };

  // Ctrl+S creates it (the form's own validation)
  useEffect(
    () =>
      registerSaveTarget({
        save: () => save(),
        canSave: () => (busy ? { ok: false, reason: m.areas.diagram.commands.saving } : { ok: true }),
        element: () => formRef.current,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [form, busy],
  );

  const before = proposal ? (proposal.field === 'requires' ? describeReqDoc(proposal.before as RequirementDoc | undefined, title) : (proposal.before as string[] | undefined)?.map(title).join(', ')) : null;
  const after = proposal
    ? proposal.field === 'requires'
      ? describeReqDoc(proposal.after as RequirementDoc | undefined, (k) => (k === proposal.key ? `«${form.title.trim() || q.newStep}»` : title(k)))
      : (proposal.after as string[] | undefined)?.map((k) => (k === proposal.key ? `«${form.title.trim() || q.newStep}»` : title(k))).join(', ')
    : null;
  const takes = proposal ? (proposal.field === 'requires' ? describeReqDoc(proposal.transferred as RequirementDoc | undefined, title) : (proposal.transferred as string[] | undefined)?.map(title).join(', ')) : null;
  const afterNode = target.mode === 'create' && target.after ? plan?.nodes[target.after] : undefined;

  return (
    <Modal
      title={target.mode === 'insert' ? q.title : q.createTitle}
      icon="addCircle"
      size="md"
      onClose={onClose}
      locked={busy}
      actions={
        <>
          <button type="button" className="btn btn-text" onClick={() => openDialog({ kind: 'wizard', mode: 'step', line: form.line || null })} disabled={busy}>
            {q.moreOptions}
          </button>
          <button type="button" className="btn btn-text" onClick={onClose} disabled={busy}>
            {m.common.cancel}
          </button>
          <button type="submit" form="quick-create" className="btn btn-filled" disabled={busy || blocking.length > 0}>
            {busy ? <Busy /> : <Icon name="check" />}
            {q.create}
          </button>
        </>
      }
    >
      <form
        id="quick-create"
        ref={formRef}
        className="stack-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {target.mode === 'insert' && from && to && <p className="note">{q.between({ from: edge?.implicit ? m.diagram.start : from.title, to: to.title })}</p>}
        <TextField label={m.areas.diagram.insert.name} value={form.title} onChange={(v) => set({ title: v })} required autoFocus maxLength={PLAN_LIMITS.title} error={error === q.errors['title-empty'] ? error : undefined} />
        <fieldset className="quick-kinds">
          <legend className="field-label">{q.kind}</legend>
          <div className="chip-row" role="radiogroup" aria-label={q.kind}>
            {KINDS.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={form.kind === k} className={`chip ${form.kind === k ? 'chip-on' : ''}`} onClick={() => set({ kind: k })}>
                {q.kinds[k]}
              </button>
            ))}
          </div>
        </fieldset>
        {form.kind === 'decision' && <TextArea label={q.options} hint={q.optionsHint} value={form.options} onChange={(v) => set({ options: v })} rows={3} error={error === q.twoOptions ? error : undefined} />}
        {form.kind === 'event' && (
          <div className="input-row">
            <TextField label={m.editor.date} type="date" value={form.day} onChange={(v) => set({ day: v })} />
            <TextField label={m.editor.time} type="time" value={form.time} onChange={(v) => set({ time: v })} />
          </div>
        )}
        <SelectField
          label={q.line}
          value={form.line}
          onChange={(v) => set({ line: v })}
          error={error === q.chooseLine ? error : undefined}
          options={[...(form.line ? [] : [{ value: '', label: q.chooseLine }]), ...lanes.map((l) => ({ value: l.uid, label: l.name }))]}
        />
        {proposal && (
          <section className="callout callout-outline quick-proposal" aria-label={q.proposal}>
            <div className="stack-sm">
              <p className="text-strong">{q.proposal}</p>
              {takes && <p>{q.newRequires({ req: takes })}</p>}
              <p>{q.targetBefore({ step: to?.title ?? '', req: before ?? q.nothing })}</p>
              <p>{q.targetAfter({ step: to?.title ?? '', req: after ?? q.nothing })}</p>
              {proposal.replaced > 1 && <p className="field-hint">{q.replacedMany({ n: proposal.replaced })}</p>}
            </div>
          </section>
        )}
        {afterNode && (
          <label className="check-row">
            <input type="checkbox" checked={form.after} onChange={(e) => set({ after: e.target.checked })} />
            <span>{q.afterStep({ step: afterNode.title })}</span>
          </label>
        )}
        {error && error !== q.errors['title-empty'] && error !== q.twoOptions && error !== q.chooseLine && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {issues.length > 0 && <IssueList issues={issues} showLinks={false} />}
      </form>
    </Modal>
  );
}

/** Undoing a creation: B gets its requirement back, the new step goes (one edit) */
function undoOps(created: string, p: InsertProposal | null, targetUid: string | null): EditOp[] {
  const ops: EditOp[] = [];
  if (p && targetUid) ops.push({ op: 'step.update', uid: targetUid, set: p.field === 'requires' ? { requires: (p.before as RequirementDoc | undefined) ?? null } : { suggested: (p.before as string[] | undefined) ?? null } });
  ops.push({ op: 'step.delete', uid: created, detach: true });
  return ops;
}

/** Whether the plan is still as the creation left it (else undoing it would undo later work): null when it is */
function conflictOf(created: string, p: InsertProposal | null, targetUid: string | null): string | null {
  const s = getState();
  const changed = t().areas.diagram.undo.changedSince;
  const plan = planOf(s);
  const doc = s.data?.document;
  if (!plan?.uidToId[created] || !doc) return changed;
  if (!p || !targetUid) return null;
  const b = doc.lines.flatMap((l) => l.steps).find((x) => x.uid === targetUid);
  if (!b) return changed;
  const now = p.field === 'requires' ? b.requires : b.suggested;
  return JSON.stringify(now) === JSON.stringify(p.after) ? null : changed;
}

export const quickCreateFor = (edge: InsertEdge): QuickCreateTarget | null => (edge.kind === 'link' || edge.back ? null : { mode: 'insert', edge });
