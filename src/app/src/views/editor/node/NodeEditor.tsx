import type { Issue } from '@plan/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { setDevicePref, useDevicePref } from '../../../app/device.ts';
import { applyEdit, type EditResult } from '../../../app/editing.ts';
import { addFiles } from '../../../app/files.ts';
import { navigateToUid } from '../../../app/navigate.ts';
import { evaluationOf, planOf, useEvaluation, usePlan } from '../../../app/plan.ts';
import { runIntent } from '../../../app/progress.ts';
import { getState, useStore } from '../../../app/store.ts';
import type { CreateNodeRequest } from '../../../app/types.ts';
import { openDialog, openNode } from '../../../app/ui.ts';
import { useI18n } from '../../../i18n/index.ts';
import { issueText } from '../../../lib/issues.ts';
import { savedSelection } from '../../sheet/decisionModel.ts';
import { Switch } from '../../ui/Field.tsx';
import { Icon } from '../../ui/Icon.tsx';
import { IconButton } from '../../ui/IconButton.tsx';
import { buildDraftCommand, createDraft, draftFromStep, readEditorMode, updateDraft, validateDraft, type DraftContext, type DraftField, type DraftSeed, type NodeDraft } from '../draft/draft.ts';
import { draftFieldOfIssue, FIELD_PLACE, goToStage, listSections, markOf, placeOfFirstError, SIMPLE_STAGES, startSession, switchMode, visibleProblems, type AdvancedSection, type EditorSession } from '../draft/session.ts';
import { same } from '../model.ts';
import { EditorShell, type EditorTab } from '../Shell.tsx';
import { useEditCheck } from '../useEditCheck.ts';
import { AdvancedForm } from './AdvancedForm.tsx';
import { SimpleFlow, SimpleStepper } from './SimpleFlow.tsx';
import '../editor.css';
import '../../ui/controls/controls.css';

/**
 * REQ_EDITOR_BASE / _SIMPLE / _AVANZADO / _AJUSTE, REQ_NAVIGATE_ON_CREATE: the one node editor, to
 * create a step (from any context: the wizard, a menu, the calendar's «Create event») and to edit it.
 *
 * The draft lives here, outside both modes: the mode of this device (Settings → «advanced settings»,
 * also switchable from the editor itself) only decides how it is presented, so changing it keeps the
 * values, the place, the unfinished texts and the field errors. Both modes save the same command
 * through the same pipeline (checkEdit while typing, applyEdit on save); with errors, «Save» takes
 * the person to the first field to fix. A failed save keeps everything (and offers to try again);
 * a created step is shown at once by its uid (its tab, its collapsed line, its boxes).
 */

export type NodeEditorTarget = { kind: 'create'; request: CreateNodeRequest } | { kind: 'edit'; uid: string; tab?: 'files' | 'state' };

const seedOf = (r: CreateNodeRequest): DraftSeed => ({
  title: r.title,
  line: r.lineUid ?? null,
  group: r.groupUid ?? null,
  date: r.date,
  time: r.time,
  endDate: r.endDate,
  endTime: r.endTime,
  allDay: r.allDay,
  duration: r.durationMin && r.durationMin > 0 && Number.isInteger(r.durationMin) ? (r.durationMin % 60 === 0 ? `${r.durationMin / 60} h` : `${r.durationMin} min`) : undefined,
});

/** Draft values compared to know whether something was written (the proposed uids never count) */
const comparable = (d: NodeDraft): unknown => ({ ...d, uid: '', newGroup: { ...d.newGroup, uid: '' }, files: d.files.length });

/** Gives the keyboard focus to a field (opening the «More options» that hides it) */
function focusField(field: DraftField): void {
  const run = () => {
    const el = document.getElementById(`ed-${field}`);
    if (!el) return;
    const details = el.closest('details');
    if (details && !details.open) details.open = true;
    const target = el.matches('input, select, textarea, button, [tabindex]') ? el : el.querySelector<HTMLElement>('input, select, textarea, button, [tabindex]');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
  };
  // After the stage or section of the field is drawn
  requestAnimationFrame(() => requestAnimationFrame(run));
}

export function NodeEditor({ target, onClose }: { target: NodeEditorTarget; onClose: () => void }) {
  const plan = usePlan();
  const doc = useStore((s) => s.data?.document ?? null);
  const ev = useEvaluation();
  if (!plan || !doc) return null;
  return <NodeEditorBody target={target} onClose={onClose} ctx={{ plan, doc, ev }} />;
}

function NodeEditorBody({ target, onClose, ctx }: { target: NodeEditorTarget; onClose: () => void; ctx: DraftContext }) {
  const { m } = useI18n();
  const x = m.areas.editor;
  const [initial] = useState<NodeDraft | null>(() => (target.kind === 'create' ? createDraft(ctx, seedOf(target.request)) : draftFromStep(ctx, target.uid)));
  const [draft, setDraft] = useState<NodeDraft | null>(initial);
  const mode = readEditorMode(useDevicePref('editorMode'));
  const [session, setSession] = useState<EditorSession>(() => {
    const s = startSession(mode, initial ?? createDraft(ctx));
    return target.kind === 'edit' && target.tab ? { ...s, section: target.tab, stage: target.tab === 'state' ? 'review' : 'properties' } : s;
  });
  const [busy, setBusy] = useState(false);
  const [serverIssues, setServerIssues] = useState<Issue[]>([]);
  const [retry, setRetry] = useState<(() => Promise<EditResult>) | null>(null);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  // REQ_EDITOR_TUNING: the preference changed (here or in Settings) while editing: same draft, same place
  useEffect(() => {
    const d = draftRef.current;
    if (d) setSession((s) => switchMode(s, mode, d));
  }, [mode]);

  const set = (p: Partial<NodeDraft>) => {
    setDraft((d) => (d ? updateDraft(d, p) : d));
    setServerIssues([]);
    setSaveNote(null);
  };
  const base = target.kind === 'edit' ? initial : null;
  const command = useMemo(() => (draft ? buildDraftCommand(draft, base, ctx) : null), [draft, base, ctx]);
  const { issues, blocking, checking } = useEditCheck(command?.ops ?? null);
  const problems = useMemo(() => (draft ? validateDraft(draft, ctx) : []), [draft, ctx]);

  if (!draft || !initial) {
    // The step is gone (deleted elsewhere): nothing to edit, said once
    return (
      <EditorShell title={m.editor.editStep} icon="edit" tabs={[]} tab="" onTab={() => undefined} dirty={false} busy={false} checking={false} issues={[]} blocking={0} onSave={() => undefined} onClose={onClose}>
        <p className="callout callout-warn">
          <Icon name="warning" />
          {x.gone}
        </p>
      </EditorShell>
    );
  }

  const shown = visibleProblems(problems, session);
  const ownKey = command?.key ?? (ctx.plan.uidToId[draft.uid] || draft.key || null);
  const allIssues = [...issues, ...serverIssues];
  const ownBlocking = [...blocking, ...serverIssues.filter((i) => i.severity === 'error')].filter((i) => !i.nodeId || i.nodeId === ownKey);
  const issueFields = allIssues.map((i) => ({ field: draftFieldOfIssue(i), blocking: i.severity === 'error' && (!i.nodeId || i.nodeId === ownKey) }));
  const err = (f: DraftField): string | null => {
    const p = shown.find((pr) => pr.field === f && pr.severity === 'error') ?? shown.find((pr) => pr.field === f);
    if (p) return x.problems[p.code](p.params);
    const i = ownBlocking.find((iss) => draftFieldOfIssue(iss) === f);
    return i ? issueText(i) : null;
  };
  const dirty = target.kind === 'create' ? !same(comparable(draft), comparable(initial)) : command !== null;
  const errorFields = [...problems.filter((p) => p.severity === 'error').map((p) => p.field), ...ownBlocking.map(draftFieldOfIssue).filter((f): f is DraftField => f !== null)];

  const save = async () => {
    if (busy) return;
    // Nothing is sent with something to fix: the first field with an error, in the order of the mode
    const first = placeOfFirstError(errorFields, session);
    if (first || (ownBlocking.length && !errorFields.length)) {
      if (first) {
        setSession(first.session);
        focusField(first.field);
      } else setSession((s) => ({ ...s, attempted: true }));
      return;
    }
    if (!command) return;
    setBusy(true);
    setSaveNote(null);
    setRetry(null);
    try {
      // REQ_DECISION_ROUTES_UI: keep the chosen route before the decision becomes single
      for (const intent of command.intents) {
        await runIntent(intent, { quiet: true });
        const after = evaluationOf(getState());
        if (intent.type === 'choose-many' && after && JSON.stringify(savedSelection(after, intent.nodeId)) !== JSON.stringify(intent.options)) {
          setSaveNote(x.saveFailed);
          return;
        }
      }
      const r = await applyEdit(command.ops, target.kind === 'create' ? m.editor.created({ title: draft.title.trim() }) : m.editor.saved);
      if (!r.ok) {
        setServerIssues(r.issues);
        if (r.retry) {
          setRetry(() => r.retry ?? null);
          setSaveNote(x.saveKept);
        } else if (!r.issues.length) setSaveNote(x.saveKept);
        else {
          const place = placeOfFirstError(
            r.issues.map(draftFieldOfIssue).filter((f): f is DraftField => f !== null),
            session,
          );
          if (place) {
            setSession(place.session);
            focusField(place.field);
          }
        }
        return;
      }
      if (target.kind === 'create') {
        const uid = r.uidMap[command.uid] ?? command.uid;
        if (draft.files.length) await addFiles(uid, 'step', draft.files);
        onClose();
        const back = target.request.returnTo;
        // REQ_NAVIGATE_ON_CREATE: the new step, wherever it went (another tab, a collapsed line or box)
        navigateToUid(uid, { sheet: true, keepView: !!back && back.view !== 'diagram' });
        back?.onCreated?.({ uid, key: planOf(getState())?.uidToId[uid] ?? null, lineUid: command.lineUid, queued: !!r.queued });
      } else {
        onClose();
        const k = planOf(getState())?.uidToId[draft.uid];
        if (k) openNode(k, { sheet: true });
      }
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    onClose();
    if (target.kind === 'create') target.request.returnTo?.onClosed?.();
  };

  const modeSwitch = (
    <div className="ed-toolbar">
      <Switch label={x.modes.advanced} hint={mode === 'advanced' ? x.modes.advancedHint : x.modes.simpleHint} checked={mode === 'advanced'} onChange={(v) => setDevicePref('editorMode', v ? 'advanced' : 'simple')} />
    </div>
  );

  const sections = listSections(draft);
  const tabs: EditorTab[] = sections.map((s) => ({
    id: s,
    label: s === 'amounts' || s === 'rules' || s === 'state' ? x.sections[s] : s === 'checklist' ? m.checklist.title : m.editor.sections[s],
    icon: SECTION_ICONS[s],
    errors: markOf(shown, issueFields, { section: s }) === 'error' ? Math.max(1, shown.filter((p) => p.severity === 'error' && FIELD_PLACE[p.field].section === s).length) : undefined,
  }));
  const stageIndex = SIMPLE_STAGES.indexOf(session.stage);
  const props = { d: draft, set, ctx, err, guided: mode === 'simple' };

  const footer = (
    <>
      {mode === 'simple' && (
        <>
          <button type="button" className="btn btn-text" disabled={busy || stageIndex <= 0} onClick={() => setSession((s) => goToStage(s, SIMPLE_STAGES[stageIndex - 1] ?? s.stage))}>
            <Icon name="chevronLeft" />
            {m.common.back}
          </button>
          {stageIndex < SIMPLE_STAGES.length - 1 && (
            <button type="button" className="btn btn-outlined" disabled={busy} onClick={() => setSession((s) => goToStage(s, SIMPLE_STAGES[stageIndex + 1] ?? s.stage))}>
              {m.common.next}
              <Icon name="chevronRight" />
            </button>
          )}
        </>
      )}
      {target.kind === 'edit' && <IconButton icon="del" label={m.sheet.delete} onClick={() => openDialog({ kind: 'deleteStep', uid: draft.uid })} className="text-error" />}
    </>
  );

  return (
    <EditorShell
      title={target.kind === 'create' ? m.editor.newStep : m.editor.editStep}
      icon={target.kind === 'create' ? 'wand' : 'edit'}
      tabs={tabs}
      tab={sections.includes(session.section) ? session.section : 'basics'}
      onTab={(t) => setSession((s) => ({ ...s, section: t as AdvancedSection }))}
      header={mode === 'simple' ? <SimpleStepper session={session} onStage={(st) => setSession((s) => goToStage(s, st))} mark={(st) => markOf(shown, issueFields, { stage: st })} /> : undefined}
      toolbar={modeSwitch}
      dirty={dirty}
      busy={busy}
      checking={checking}
      issues={allIssues}
      blocking={ownBlocking.length}
      onSave={() => void save()}
      saveLabel={target.kind === 'create' ? m.common.create : undefined}
      saveLeadsToErrors
      onClose={close}
      extraActions={footer}
    >
      {mode === 'simple' ? (
        <SimpleFlow {...props} session={session} onStage={(st) => setSession((s) => goToStage(s, st))} problems={shown} issueTexts={allIssues.filter((i) => !draftFieldOfIssue(i)).map((i) => issueText(i))} />
      ) : (
        <AdvancedForm {...props} section={sections.includes(session.section) ? session.section : 'basics'} />
      )}
      {saveNote && (
        <div className="callout callout-warn ed-save-note" role="alert">
          <Icon name="warning" />
          <span className="flex-1">{saveNote}</span>
          {retry && (
            <button
              type="button"
              className="btn btn-tonal btn-sm"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const r = await retry();
                setBusy(false);
                if (r.ok) {
                  setRetry(null);
                  setSaveNote(null);
                  onClose();
                  const uid = r.uidMap[command?.uid ?? draft.uid] ?? command?.uid ?? draft.uid;
                  if (target.kind === 'create') navigateToUid(uid, { sheet: true, keepView: !!target.request.returnTo && target.request.returnTo.view !== 'diagram' });
                }
              }}
            >
              <Icon name="refresh" />
              {m.areas.offline.retryEdit}
            </button>
          )}
        </div>
      )}
    </EditorShell>
  );
}

const SECTION_ICONS: Record<AdvancedSection, EditorTab['icon']> = {
  basics: 'editNote',
  connections: 'sitemap',
  dates: 'event',
  options: 'callSplit',
  amounts: 'tag',
  rules: 'block',
  checklist: 'checklist',
  details: 'info',
  files: 'attachFile',
  advanced: 'tune',
  state: 'play',
};
