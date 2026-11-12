import { FILE_LIMITS } from '@plan/config';
import { useRef, useSyncExternalStore } from 'react';
import { flowsApi } from '../../app/flowsApi.ts';
import { createImportSession, type ImportSession } from '../../app/importSession.ts';
import { getState, useStore } from '../../app/store.ts';
import type { PlanRoute } from '../../app/types.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { Modal } from '../ui/Modal.tsx';
import { afterImport } from './AiFlowDialog.tsx';
import { LeaveQuestion, useFlowExit } from './FlowExit.tsx';
import { ImportActions, YamlImporter } from './importer/YamlImporter.tsx';

/**
 * The direct upload of YAML from Options (v0.8.3 request: «Ofrecer una carga directa de YAML en
 * Opciones»), independent of the download and of the AI flow: the file (or the pasted text) is
 * validated and previewed before anything changes, on the route chosen here — update the current
 * plan or replace it (with the replacement safeguards, checked again by the server).
 */
export function YamlImportDialog({ route: initial = null }: { route?: PlanRoute | null }) {
  const { m } = useI18n();
  const t = m.areas.flows.options;
  const hasContent = useStore((s) => (s.data?.document.lines.length ?? 0) > 0 || s.attachments.length > 0);
  const title = useStore((s) => s.data?.definition.title ?? '');
  const completeRef = useRef<() => void>(() => undefined);
  const ref = useRef<ImportSession | null>(null);
  ref.current ??= createImportSession({
    route: initial ?? (hasContent ? 'modify' : 'replace'),
    limitBytes: getState().config?.yamlMaxBytes ?? FILE_LIMITS.yamlBytes,
    api: { preview: flowsApi.previewUpload, apply: flowsApi.applyUpload },
    onApplied: async (applied) => {
      await afterImport(applied);
      completeRef.current();
    },
  });
  const session = ref.current;
  const s = useSyncExternalStore(session.subscribe, session.getState);
  const busy = s.stage === 'checking' || s.stage === 'applying';
  const exit = useFlowExit({ busy });
  completeRef.current = exit.complete;
  const locked = s.stage !== 'input';
  return (
    <>
      <Modal title={t.importTitle} icon="uploadFile" size="lg" fullOnPhone className="flow-dialog" locked={busy} onClose={() => exit.request('close-button')} actions={<ImportActions session={session} onCancel={() => exit.request('cancel')} />}>
        <div className="stack">
          <fieldset className="stack-xs" disabled={locked}>
            <legend className="field-label">{t.routeLabel}</legend>
            <div className="seg import-route" role="radiogroup" aria-label={t.routeLabel}>
              {(['modify', 'replace'] as const).map((r) => (
                <button key={r} type="button" role="radio" aria-checked={s.route === r} disabled={locked || (r === 'modify' && !hasContent)} onClick={() => session.setRoute(r)}>
                  <Icon name={r === 'modify' ? 'editNote' : 'swapHoriz'} />
                  <span>{r === 'modify' ? t.routeModify : hasContent ? t.routeReplace : t.routeCreate}</span>
                </button>
              ))}
            </div>
            <p className="field-hint">{s.route === 'modify' ? t.routeModifyHint : hasContent ? t.routeReplaceHint : t.routeCreateHint}</p>
          </fieldset>
          <YamlImporter session={session} planTitle={title} />
        </div>
      </Modal>
      {exit.asking && <LeaveQuestion draftKept={false} onStay={exit.stay} onLeave={exit.leave} />}
    </>
  );
}
