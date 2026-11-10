import { ASSISTANT_DRAFT } from '@plan/config';
import type { AssistantDraft } from '@plan/core';
import { assistantSuggestions, importMessages } from '@plan/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { emptyAssistantDraft, persistAssistantDraft, readAssistantDraft, reconcileAssistantDraft, useSyncedAssistantDraft, type AssistantDraftScope } from '../../app/assistantDrafts.ts';
import { assistantDoc, chooseYaml } from '../../app/files.ts';
import { useStore } from '../../app/store.ts';
import type { PlanRoute } from '../../app/types.ts';
import { closeDialog, openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { TextArea } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { ReplaceWarning } from './PlanRoutes.tsx';

/** Rows of the boxes: more than the suggestion, so it never fills the whole box */
const ROWS = 9;
const AUTOSAVE_MS = 600;

/**
 * The document for an assistant, for one route. «Modify» (APP_EDITAR_SECCION_*): two boxes, the
 * changes to the tasks of the plan (required) and the changes to its structure (optional), which go
 * to sections «.1» and «.2» of the document; the current plan goes inside it. «Replace»: one box
 * for the new plan, with the warning of what a replacement deletes. Each box says what it is for
 * and suggests ideas in light text (APP_TEXTBOX_EXPLICACIONES, APP_PLACEHOLDER_*). The person gives
 * the document to an assistant as it is and uploads the YAML it answers with, on the same route.
 */
export function AssistantDialog({ route }: { route: PlanRoute }) {
  const accountUid = useStore((s) => s.session?.uid);
  const planUid = useStore((s) => s.meta?.planUid);
  const mode = route === 'modify' ? 'update' : 'create';
  if (!accountUid || !planUid) return null;
  return <AssistantForm key={`${accountUid}:${planUid}:${mode}`} route={route} accountUid={accountUid} planUid={planUid} mode={mode} />;
}

function AssistantForm({ route, accountUid, planUid, mode }: AssistantDraftScope & { route: PlanRoute }) {
  const { m, locale } = useI18n();
  const d = m.docs;
  const [scope] = useState({ accountUid, planUid, mode });
  const [draft, setDraft] = useState(() => readAssistantDraft(scope) ?? emptyAssistantDraft());
  const [pending, setPending] = useState(() => readAssistantDraft(scope)?.pending ?? false);
  const [review, setReview] = useState<AssistantDraft>();
  const [draftSaveFailed, setDraftSaveFailed] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const interaction = useRef(0);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const [suggestionIndex] = useState(() => Math.floor(Math.random() * 20));
  const lines = useStore((s) => s.data?.document.lines.length ?? 0);
  const steps = useStore((s) => s.data?.definition.tasks.length ?? 0);
  const files = useStore((s) => s.attachments.length);
  const connection = useStore((s) => s.conn);
  const modify = mode === 'update';
  const suggestion = assistantSuggestions(locale, mode)[suggestionIndex];
  const copy = importMessages(locale);

  const syncDraft = useCallback(async (override?: { revision: string | null }) => {
    if (override) setReviewBusy(true);
    const before = interaction.current;
    try {
      const result = await reconcileAssistantDraft(scope, override);
      if (!result || interaction.current !== before) return;
      setDraft(result.draft);
      setReview(result.review);
      setPending(result.pending);
      setDraftSaveFailed(false);
    } catch {
      if (interaction.current === before) setDraftSaveFailed(true);
    } finally {
      if (override) setReviewBusy(false);
    }
  }, [scope]);
  useEffect(() => {
    if (connection === 'live') void syncDraft();
  }, [connection, syncDraft]);
  useEffect(() => {
    if (!pending || review || connection !== 'live' || storageFailed) return;
    const timer = window.setTimeout(() => void syncDraft(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [draft.request, draft.structure, pending, review, connection, storageFailed, syncDraft]);

  const edit = (field: 'request' | 'structure', value: string) => {
    interaction.current++;
    const saved = readAssistantDraft(scope);
    const next = { ...draft, [field]: value, revision: saved?.pending ? saved.revision : draft.revision };
    setDraft(next);
    const stored = persistAssistantDraft(scope, next);
    setStorageFailed(!stored);
    if (stored) setPending(true);
    setDone(false);
  };
  const leave = (action: () => void) => {
    if (!done && !window.confirm(m.leave.unsaved)) return;
    if (pending && !review && connection === 'live') void syncDraft();
    action();
  };
  const run = async () => {
    setBusy(true);
    const ok = await assistantDoc(mode, draft.request, modify ? draft.structure : '');
    setBusy(false);
    setFailed(!ok);
    if (ok) setDone(true);
  };
  return (
    <Modal
      title={modify ? m.routes.modify : m.routes.replace}
      icon="smartToy"
      size="md"
      fullOnPhone
      onClose={() => leave(closeDialog)}
      locked={busy}
      actions={
        done ? (
          <>
            <button type="button" className="btn btn-text" onClick={closeDialog}>
              {m.common.close}
            </button>
            <button
              type="button"
              className="btn btn-filled"
              onClick={() => {
                closeDialog();
                void chooseYaml(route);
              }}
            >
              <Icon name="uploadFile" />
              {m.routes.withYaml}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-text" onClick={() => leave(() => openDialog({ kind: 'routes', via: 'ai' }))} disabled={busy}>
              {m.common.back}
            </button>
            <button type="button" className="btn btn-filled" disabled={busy || !draft.request.trim() || connection !== 'live'} onClick={() => void run()}>
              {busy ? <Busy /> : <Icon name="download" />}
              {failed ? m.common.retry : d.download}
            </button>
          </>
        )
      }
    >
      <div className="stack">
        {!modify && (lines > 0 || steps > 0 || files > 0) && <ReplaceWarning lines={lines} steps={steps} files={files} />}
        <p className="note">{modify ? d.modeUpdateHint : d.modeCreateHint}</p>
        {modify ? (
          <>
            <TextArea label={d.tasksLabel} hint={d.tasksExplain} value={draft.request} onChange={(value) => edit('request', value)} rows={ROWS} required maxLength={ASSISTANT_DRAFT.requestChars} placeholder={suggestion} className="field-ideas" />
            <TextArea label={d.structureLabel} hint={d.structureExplain} value={draft.structure} onChange={(value) => edit('structure', value)} rows={ROWS - 2} maxLength={ASSISTANT_DRAFT.structureChars} placeholder={d.structurePlaceholder} className="field-ideas" />
          </>
        ) : (
          <TextArea label={d.createLabel} hint={d.createExplain} value={draft.request} onChange={(value) => edit('request', value)} rows={ROWS + 2} required maxLength={ASSISTANT_DRAFT.requestChars} placeholder={suggestion} className="field-ideas" />
        )}
        {storageFailed && <p className="callout callout-error" role="alert">{copy.draftError}</p>}
        {pending && !review && !storageFailed && <p className="note" role="status">{copy.draftPending}</p>}
        {draftSaveFailed && connection === 'live' && <button type="button" className="btn btn-tonal" onClick={() => void syncDraft()}>{m.common.retry}</button>}
        {review && <div className="callout callout-warn stack" role="status">
          <p>{review.revision === draft.revision ? copy.draftReview : copy.draftConflict}</p>
          <details className="details">
            <summary>{copy.before}</summary>
            <p className="draft-literal">{review.request}</p>
            {review.structure && <p className="draft-literal">{review.structure}</p>}
          </details>
          <div className="chip-row">
            <button type="button" className="btn btn-tonal" disabled={reviewBusy} onClick={() => {
              interaction.current++;
              setStorageFailed(!useSyncedAssistantDraft(scope, review));
              setDraft(review);
              setReview(undefined);
              setPending(false);
            }}>{copy.useServerDraft}</button>
            <button type="button" className="btn btn-filled" disabled={reviewBusy || connection !== 'live'} onClick={() => void syncDraft({ revision: review.revision })}>{copy.saveLocalDraft}</button>
          </div>
        </div>}
        <ol className="steps-list">
          {d.flow.map((step, i) => (
            <li key={i} className={done && i === 0 ? 'step-done' : ''}>
              {step}
            </li>
          ))}
        </ol>
        {done && (
          <p className="callout callout-ok" role="status">
            <Icon name="checkCircle" />
            {d.downloaded}
          </p>
        )}
      </div>
    </Modal>
  );
}
