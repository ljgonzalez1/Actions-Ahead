import { cleanNotes } from '@plan/core/policy';
import { useState } from 'react';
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
const REQUEST_MAX = 20_000;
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
  const { m } = useI18n();
  const d = m.docs;
  const [request, setRequest] = useState('');
  const [structure, setStructure] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [failed, setFailed] = useState(false);
  const lines = useStore((s) => s.data?.document.lines.length ?? 0);
  const steps = useStore((s) => s.data?.definition.tasks.length ?? 0);
  const files = useStore((s) => s.attachments.length);
  const modify = route === 'modify';
  const run = async () => {
    setBusy(true);
    const ok = await assistantDoc(modify ? 'update' : 'create', cleanNotes(request, REQUEST_MAX), modify ? cleanNotes(structure, STRUCTURE_MAX) : '');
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
            <button type="button" className="btn btn-filled" disabled={busy || !request.trim()} onClick={() => void run()}>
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
            <TextArea label={d.tasksLabel} hint={d.tasksExplain} value={request} onChange={setRequest} rows={ROWS} required maxLength={REQUEST_MAX} placeholder={d.tasksPlaceholder} className="field-ideas" />
            <TextArea label={d.structureLabel} hint={d.structureExplain} value={structure} onChange={setStructure} rows={ROWS - 2} maxLength={STRUCTURE_MAX} placeholder={d.structurePlaceholder} className="field-ideas" />
          </>
        ) : (
          <TextArea label={d.createLabel} hint={d.createExplain} value={request} onChange={setRequest} rows={ROWS + 2} required maxLength={REQUEST_MAX} placeholder={d.createPlaceholder} className="field-ideas" />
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
