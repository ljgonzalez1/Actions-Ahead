import { ASSISTANT_FLOW, FILE_LIMITS } from '@plan/config';
import { cleanNotes } from '@plan/core/policy';
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createDraftController, type DraftController, type DraftFlow } from '../../app/drafts.ts';
import { flowsApi } from '../../app/flowsApi.ts';
import { createImportSession, type ImportSession } from '../../app/importSession.ts';
import { getState, update, useStore } from '../../app/store.ts';
import { reloadSnapshot } from '../../app/sync.ts';
import type { ErrorInfo, PlanRoute } from '../../app/types.ts';
import { errorInfo, showSnack } from '../../app/ui.ts';
import { pickSuggestion, suggestionsOf } from '../../app/suggestions.ts';
import { t, useI18n } from '../../i18n/index.ts';
import { saveBlob } from '../../lib/files.ts';
import { Icon } from '../ui/Icon.tsx';
import { Busy } from '../ui/Lottie.tsx';
import { Modal } from '../ui/Modal.tsx';
import { LeaveQuestion, useFlowExit } from './FlowExit.tsx';
import { ImportActions, useImportState, YamlImporter } from './importer/YamlImporter.tsx';
import { ReplaceWarning } from './ReplaceWarning.tsx';
import { DraftStatusLine, DraftConflict } from './DraftStatus.tsx';
import { errorSentence } from './errorSentence.ts';

type Step = 'choose' | 'request' | 'answer';
const STEPS: readonly Step[] = ['choose', 'request', 'answer'];

/** What the current plan has (a replacement of a plan with content warns and asks twice) */
function useContent() {
  const lines = useStore((s) => s.data?.document.lines.length ?? 0);
  const steps = useStore((s) => s.data?.definition.tasks.length ?? 0);
  const files = useStore((s) => s.attachments.length);
  return { lines, steps, files, any: lines > 0 || steps > 0 || files > 0 };
}

const flowOf = (route: PlanRoute): DraftFlow => (route === 'replace' ? 'create' : 'update');

/** After a completed import: the plan on the screen is the new one, and the view fits it */
export async function afterImport(route: PlanRoute): Promise<void> {
  await reloadSnapshot();
  update((s) => ({ fitSeq: s.fitSeq + 1 }));
  showSnack(route === 'replace' ? t().upload.replaced : t().upload.applied);
}

/** The drafts of this dialog, one per flow (switching between replace and edit keeps both) */
function useDrafts(): (flow: DraftFlow) => DraftController {
  const account = useStore((s) => s.session?.uid ?? '');
  const plan = useStore((s) => s.meta?.planUid ?? null);
  const map = useRef(new Map<DraftFlow, DraftController>());
  useEffect(() => {
    const drafts = map.current;
    const retry = () => drafts.forEach((d) => d.retryNow());
    window.addEventListener('online', retry);
    return () => {
      window.removeEventListener('online', retry);
      // What was typed and not sent yet goes now, for its own account only (the copy of this device keeps it anyway)
      for (const d of drafts.values()) void d.flush().finally(() => d.dispose());
      drafts.clear();
    };
  }, []);
  return (flow) => {
    let d = map.current.get(flow);
    if (!d) {
      d = createDraftController({
        flow,
        account,
        plan,
        deps: {
          api: { get: flowsApi.draft, save: flowsApi.saveDraft },
          storage: safeStorage(),
          setTimer: (fn, ms) => window.setTimeout(fn, ms),
          clearTimer: (id) => window.clearTimeout(id as number),
          now: () => new Date(),
          // Bound to the account that opened the dialog: never sent while another one is signed in
          signedIn: () => getState().session?.uid ?? null,
        },
      });
      map.current.set(flow, d);
      void d.open();
    }
    return d;
  };
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The flow's steps, on top: the ones done can be visited again */
function Stepper({ step, onGo, canAnswer }: { step: Step; onGo: (s: Step) => void; canAnswer: boolean }) {
  const { m } = useI18n();
  const a = m.areas.flows.ai;
  const at = STEPS.indexOf(step);
  return (
    <ol className="flow-steps" aria-label={a.stepsLabel}>
      {STEPS.map((s, i) => {
        const reachable = i <= at || (s === 'answer' && canAnswer);
        return (
          <li key={s} className={`flow-step ${i < at ? 'is-done' : ''} ${i === at ? 'is-current' : ''}`}>
            <button type="button" aria-current={i === at ? 'step' : undefined} disabled={!reachable || i === at} onClick={() => onGo(s)}>
              <span className="flow-step-n" aria-hidden="true">
                {i < at ? <Icon name="check" /> : i + 1}
              </span>
              <span className="flow-step-label">
                <span className="sr-only">{a.stepOf({ n: i + 1, total: STEPS.length })} </span>
                {a.steps[s]}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function ChooseStep({ route, onChoose, content }: { route: PlanRoute | null; onChoose: (r: PlanRoute) => void; content: ReturnType<typeof useContent> }) {
  const { m } = useI18n();
  const a = m.areas.flows.ai;
  const option = (r: PlanRoute, icon: 'editNote' | 'swapHoriz' | 'wand', title: string, hint: string, disabled = false, note?: string) => (
    <li>
      <button type="button" className={`flow-option ${route === r ? 'is-chosen' : ''}`} aria-pressed={route === r} disabled={disabled} onClick={() => onChoose(r)} data-autofocus={route === r || (!route && !disabled) ? '' : undefined}>
        <Icon name={icon} size="1.5rem" />
        <span className="min-w-0 flex-1">
          <span className="flow-option-title">{title}</span>
          <span className="flow-option-hint">{hint}</span>
          {note && <span className="flow-option-note">{note}</span>}
        </span>
        <Icon name="chevronRight" />
      </button>
    </li>
  );
  return (
    <div className="stack">
      <p>{a.intro}</p>
      <ul className="flow-options" aria-label={a.chooseLabel}>
        {content.any ? option('modify', 'editNote', a.edit, a.editHint) : option('modify', 'editNote', a.edit, a.editHint, true, a.editNeedsPlan)}
        {content.any ? option('replace', 'swapHoriz', a.replace, a.replaceHint) : option('replace', 'wand', a.create, a.createHint)}
      </ul>
      {content.any && <p className="note">{a.replaceNote}</p>}
    </div>
  );
}

function RequestStep({
  route,
  draft,
  structure,
  content,
  onNext,
  downloaded,
  setDownloaded,
}: {
  route: PlanRoute;
  draft: DraftController;
  structure: DraftController | null;
  content: ReturnType<typeof useContent>;
  onNext: () => void;
  downloaded: boolean;
  setDownloaded: (v: boolean) => void;
}) {
  const { m, locale } = useI18n();
  const a = m.areas.flows.ai;
  const d = useSyncExternalStore(draft.subscribe, draft.getState);
  const st = useSyncExternalStore(structure?.subscribe ?? noSubscribe, structure?.getState ?? noState);
  const flow = flowOf(route);
  const id = useId();
  // One suggestion per opening of the box, for this flow and language (never saved: it is only the placeholder)
  const suggestion = useMemo(() => pickSuggestion(suggestionsOf(m, flow)) ?? '', [m, flow]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ErrorInfo | null>(null);
  const editing = route === 'modify';
  const download = async () => {
    const request = cleanNotes(d.text, ASSISTANT_FLOW.requestMax);
    if (!request.trim()) return;
    setBusy(true);
    setProblem(null);
    try {
      await Promise.all([draft.flush(), structure?.flush()]);
      const r = await flowsApi.assistantDocument({ mode: flow, request, structure: editing ? cleanNotes(st?.text ?? '', ASSISTANT_FLOW.structureMax) : undefined, locale });
      saveBlob(r.blob, r.fileName);
      setDownloaded(true);
    } catch (e) {
      setProblem(errorInfo(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      {!editing && content.any && <ReplaceWarning lines={content.lines} steps={content.steps} files={content.files} />}
      <p className="note">{editing ? m.docs.modeUpdateHint : m.docs.modeCreateHint}</p>
      <DraftConflict draft={draft} />
      <div className="field field-ideas">
        <label htmlFor={`${id}-request`} className="field-label">
          {editing ? m.docs.tasksLabel : m.docs.createLabel}
        </label>
        <div className="field-box">
          <textarea
            id={`${id}-request`}
            className="field-suggestion"
            rows={editing ? 9 : 11}
            maxLength={ASSISTANT_FLOW.requestMax}
            value={d.text}
            placeholder={suggestion}
            aria-describedby={`${id}-request-hint ${id}-request-status`}
            data-autofocus
            onChange={(e) => draft.edit(e.target.value)}
          />
        </div>
        <p id={`${id}-request-hint`} className="field-hint">
          {editing ? m.docs.tasksExplain : m.docs.createExplain} {a.suggestionHint}
        </p>
        <DraftStatusLine id={`${id}-request-status`} draft={draft} />
      </div>
      {editing && structure && st && (
        <details className="details flow-structure" open={st.text.length > 0}>
          <summary>{m.docs.structureLabel}</summary>
          <div className="field field-ideas">
            <label htmlFor={`${id}-structure`} className="sr-only">
              {m.docs.structureLabel}
            </label>
            <div className="field-box">
              <textarea id={`${id}-structure`} rows={6} maxLength={ASSISTANT_FLOW.structureMax} value={st.text} placeholder={m.docs.structurePlaceholder} aria-describedby={`${id}-structure-hint`} onChange={(e) => structure.edit(e.target.value)} />
            </div>
            <p id={`${id}-structure-hint`} className="field-hint">
              {m.docs.structureExplain}
            </p>
            <DraftStatusLine draft={structure} />
          </div>
        </details>
      )}
      <ol className="steps-list">
        {a.howTo.map((s, i) => (
          <li key={i} className={downloaded && i === 0 ? 'step-done' : ''}>
            {s}
          </li>
        ))}
      </ol>
      {problem && (
        <p className="callout callout-error" role="alert">
          <Icon name="error" />
          <span>{errorSentence(m, problem)}</span>
        </p>
      )}
      {downloaded && (
        <div className="callout callout-ok" role="status">
          <Icon name="checkCircle" />
          <div className="min-w-0 flex-1">
            <p>{a.downloaded}</p>
            <button type="button" className="btn btn-filled btn-sm mt-2" onClick={onNext}>
              <Icon name="uploadFile" />
              {a.toAnswer}
            </button>
          </div>
        </div>
      )}
      <RequestDownloadButton busy={busy} empty={!d.text.trim()} onDownload={() => void download()} />
    </div>
  );
}

const noSubscribe = () => () => undefined;
const noState = () => null;

/** Something is being sent (a preview or an apply): the dialog cannot be closed halfway */
function useSessionBusy(session: ImportSession | null): boolean {
  const s = useSyncExternalStore(session?.subscribe ?? noSubscribe, session?.getState ?? noState);
  return !!s && (s.stage === 'checking' || s.stage === 'applying');
}

function RequestDownloadButton({ busy, empty, onDownload }: { busy: boolean; empty: boolean; onDownload: () => void }) {
  const { m } = useI18n();
  const a = m.areas.flows.ai;
  return (
    <div className="stack-xs">
      <button type="button" className="btn btn-filled self-start" disabled={busy || empty} onClick={onDownload} aria-describedby={empty ? 'flow-empty-request' : undefined}>
        {busy ? <Busy /> : <Icon name="download" />}
        {busy ? m.docs.preparing : a.download}
      </button>
      {empty && (
        <p id="flow-empty-request" className="field-hint">
          {a.emptyRequest}
        </p>
      )}
    </div>
  );
}

/**
 * The single AI flow (owner's request: «one global AI flow from a robot button in the sidebar»): the
 * person chooses to edit the current plan or to replace it, writes what they want (kept as a draft,
 * with a suggestion in the empty box), downloads ONE Word document for the assistant and uploads the
 * YAML it answers with — validated and previewed before anything changes. Closing it before the end
 * asks first (REQ_UPLOAD_LEAVE); a completed import closes it.
 */
export function AiFlowDialog({ start = null }: { start?: PlanRoute | null }) {
  const { m } = useI18n();
  const a = m.areas.flows.ai;
  const content = useContent();
  const title = useStore((s) => s.data?.definition.title ?? '');
  const [route, setRoute] = useState<PlanRoute | null>(start ?? (content.any ? null : 'replace'));
  const [step, setStep] = useState<Step>(start ? 'request' : 'choose');
  const [downloaded, setDownloaded] = useState(false);
  const draftOf = useDrafts();
  const sessions = useRef(new Map<PlanRoute, ImportSession>());
  /** The flow's own close after a completed import (set below, once the guard exists) */
  const completeRef = useRef<() => void>(() => undefined);
  const sessionOf = (r: PlanRoute): ImportSession => {
    let s = sessions.current.get(r);
    if (!s) {
      s = createImportSession({
        route: r,
        // An assistant's answer is a proposal: applying it needs the manifest the person saw (REQ_DOCX_VALIDATE_CHANGES)
        source: 'assistant',
        limitBytes: getState().config?.yamlMaxBytes ?? FILE_LIMITS.yamlBytes,
        api: { preview: flowsApi.previewUpload, apply: flowsApi.applyUpload },
        onApplied: async (applied) => {
          await afterImport(applied);
          completeRef.current();
        },
      });
      sessions.current.set(r, s);
    }
    return s;
  };
  const session = route ? sessionOf(route) : null;
  const busy = useSessionBusy(session);
  const exit = useFlowExit({ busy });
  completeRef.current = exit.complete;
  const choose = (r: PlanRoute) => {
    setRoute(r);
    setDownloaded(false);
    setStep('request');
  };
  const draft = route ? draftOf(flowOf(route)) : null;
  // The optional structure box of an edit (Part C.2) keeps its own draft, on this device only
  const structure = useStructureDraft(route === 'modify');
  return (
    <>
      <Modal
        title={a.title}
        icon="smartToy"
        size="lg"
        fullOnPhone
        className="flow-dialog"
        locked={busy}
        onClose={() => exit.request('close-button')}
        header={<Stepper step={step} canAnswer={!!route} onGo={(s) => (s === 'choose' || route ? setStep(s) : undefined)} />}
        actions={
          step === 'answer' && session ? (
            <FlowImportActions session={session} onCancel={() => exit.request('cancel')} onBack={() => setStep('request')} />
          ) : step === 'request' ? (
            <>
              <button type="button" className="btn btn-text" onClick={() => exit.request('cancel')}>
                {m.common.cancel}
              </button>
              <button type="button" className="btn btn-text" onClick={() => setStep('choose')}>
                <Icon name="arrowBack" />
                {m.common.back}
              </button>
              <button type="button" className="btn btn-tonal" onClick={() => setStep('answer')}>
                {a.haveAnswer}
                <Icon name="arrowForward" />
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-text" onClick={() => exit.request('cancel')}>
              {m.common.cancel}
            </button>
          )
        }
      >
        {step === 'choose' && <ChooseStep route={route} content={content} onChoose={choose} />}
        {step === 'request' && route && draft && <RequestStep route={route} draft={draft} structure={structure} content={content} downloaded={downloaded} setDownloaded={setDownloaded} onNext={() => setStep('answer')} />}
        {step === 'answer' && route && session && (
          <div className="stack">
            <p className="text-strong">{route === 'replace' ? (content.any ? a.answerReplace : a.answerCreate) : a.answerEdit}</p>
            <YamlImporter session={session} planTitle={title} />
          </div>
        )}
      </Modal>
      {exit.asking && <LeaveQuestion draftKept={!!draft && draft.getState().text.trim().length > 0} onStay={exit.stay} onLeave={exit.leave} />}
    </>
  );
}

/** The footer of the last step: the importer's buttons, plus going back to the request */
function FlowImportActions({ session, onCancel, onBack }: { session: ImportSession; onCancel: () => void; onBack: () => void }) {
  const { m } = useI18n();
  const s = useImportState(session);
  const busy = s.stage === 'checking' || s.stage === 'applying';
  return (
    <>
      {s.stage !== 'preview' && s.stage !== 'applying' && (
        <button type="button" className="btn btn-text" disabled={busy} onClick={onBack}>
          <Icon name="arrowBack" />
          {m.common.back}
        </button>
      )}
      <ImportActions session={session} onCancel={onCancel} />
    </>
  );
}

/** A draft kept only on this device for the optional structure box (the server keeps one text per flow) */
function useStructureDraft(active: boolean): DraftController | null {
  const account = useStore((s) => s.session?.uid ?? '');
  const plan = useStore((s) => s.meta?.planUid ?? null);
  const ref = useRef<DraftController | null>(null);
  if (active && !ref.current) {
    ref.current = createDraftController({
      flow: 'update',
      account: `${account}:structure`,
      plan,
      deps: {
        // Local only: «saved» means kept on this device
        api: { get: async () => ({ draft: null }), save: async (_flow, body) => ({ draft: { flow: 'update', planUid: plan, text: body.text, revision: (body.baseRevision ?? 0) + 1, updatedAt: new Date().toISOString() } }) },
        storage: safeStorage(),
        setTimer: (fn, ms) => window.setTimeout(fn, ms),
        clearTimer: (id) => window.clearTimeout(id as number),
        now: () => new Date(),
      },
    });
    void ref.current.open();
  }
  useEffect(() => () => ref.current?.dispose(), []);
  return active ? ref.current : null;
}
