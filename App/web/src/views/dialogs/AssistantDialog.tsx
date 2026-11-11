import { cleanAssistantRequest } from '@plan/core/policy';
import { useMemo, useState } from 'react';
import { useAssistantDraft } from '../../app/assistantDraft.ts';
import { selectAssistantSuggestion } from './assistantSuggestions.ts';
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

/** Longest texts (characters), as the server accepts them */
const REQUEST_MAX = 100_000;
const STRUCTURE_MAX = 10_000;
/** Rows of the boxes: more than the suggestion, so it never fills the whole box */
const ROWS = 9;

/**
 * The document for an assistant, for one route. «Modify» (APP_EDITAR_SECCION_*): two boxes, the
 * changes to the tasks of the plan (required) and the changes to its structure (optional), which go
 * to sections «.1» and «.2» of the document; the current plan goes inside it. «Replace»: one box
 * for the new plan, with the warning of what a replacement deletes. Each box says what it is for
 * and suggests ideas in light text (APP_TEXTBOX_EXPLICACIONES, APP_PLACEHOLDER_*). The person gives
 * the document to an assistant as it is and uploads the YAML it answers with, on the same route.
 */
export function AssistantDialog({ route }: { route: PlanRoute }) {
  const { m, locale } = useI18n();
  const d = m.docs;
  const uid = useStore((s) => s.session?.uid ?? null);
  const planUid = useStore((s) => s.data?.document.plan.uid ?? '');
  const online = useStore((s) => s.conn === 'live');
  const modify = route === 'modify';
  const draft = useAssistantDraft(uid, modify ? 'update' : 'create', modify ? planUid : '', online);
  const { request, structure, setRequest, setStructure } = draft;
  const suggestion = useMemo(() => selectAssistantSuggestion(locale, modify ? 'update' : 'create'), [locale, modify]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const lines = useStore((s) => s.data?.document.lines.length ?? 0);
  const steps = useStore((s) => s.data?.definition.tasks.length ?? 0);
  const files = useStore((s) => s.attachments.length);
  const run = async () => {
    setBusy(true);
    const ok = await assistantDoc(modify ? 'update' : 'create', cleanAssistantRequest(request), modify ? cleanAssistantRequest(structure) : '');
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
      onClose={() => {
        if (done || window.confirm(m.leave.unsaved)) closeDialog();
      }}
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
            <button type="button" className="btn btn-text" onClick={() => { if (window.confirm(m.leave.unsaved)) openDialog({ kind: 'routes', via: 'ai' }); }} disabled={busy}>
              {m.common.back}
            </button>
            <button type="button" className="btn btn-filled" disabled={busy || !draft.ready || !request.trim()} onClick={() => void run()}>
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
        <p className="note" role="status" aria-live="polite">{!draft.ready ? d.draftLoading : draft.status === 'storage-error' ? d.draftLocalError : draft.status === 'conflict' ? d.draftConflict : draft.status === 'saved' ? d.draftSaved : draft.status === 'syncing' ? d.draftSyncing : d.draftLocal}</p>
        {draft.status === 'conflict' && (
          <div className="row wrap" role="group" aria-label={d.draftConflict}>
            <button className="btn btn-text" type="button" onClick={draft.loadServer}>{d.draftServer}</button>
            <button className="btn btn-outlined" type="button" onClick={() => { if (window.confirm(d.draftConfirm)) draft.keepLocal(); }}>{d.draftKeep}</button>
          </div>
        )}
        {modify ? (
          <>
            <TextArea label={d.tasksLabel} hint={d.tasksExplain} value={request} onChange={setRequest} disabled={!draft.ready} rows={ROWS} required maxLength={REQUEST_MAX} placeholder={suggestion} className="field-ideas" />
            <TextArea label={d.structureLabel} hint={d.structureExplain} value={structure} onChange={setStructure} disabled={!draft.ready} rows={ROWS - 2} maxLength={STRUCTURE_MAX} placeholder={d.structurePlaceholder} className="field-ideas" />
          </>
        ) : (
          <TextArea label={d.createLabel} hint={d.createExplain} value={request} onChange={setRequest} disabled={!draft.ready} rows={ROWS + 2} required maxLength={REQUEST_MAX} placeholder={suggestion} className="field-ideas" />
        )}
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
