import type { EditOp } from '@plan/core/edit';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { applyEdit } from '../../app/editing.ts';
import { useEvaluation, usePlan } from '../../app/plan.ts';
import { restorePractice, setPracticeCollapsed, stopPractice } from '../../app/practice.ts';
import { getState, useStore } from '../../app/store.ts';
import { confirmAction, showSnack } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { announce } from '../../lib/announce.ts';
import { copyText } from '../../lib/files.ts';
import { PRACTICE_STAGES, practiceLines, practiceReport, type PracticeReport, type PracticeStage } from '../../lib/practiceModel.ts';
import { useCompact } from '../shell/useCompact.ts';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';

/**
 * The instructions of the guided practice (app/practice.ts, lib/practiceModel.ts): a small panel
 * that stays beside the plan while the person builds it, marks every part as done as soon as the
 * plan has it (in any order) and says what to write next, with the suggested names and descriptions
 * ready to copy. It steps aside while a window is open (a dialog, an editor, the sheet of a step on
 * phones): those windows show the same instruction at their top (PracticeHint). At the end it offers
 * to keep the practice or to remove its two lines.
 */

type Item = 'line1' | 'a' | 'b' | 'c' | 'd' | 'line2' | 'e' | 'f' | 'g';
const ITEM_OF: Partial<Record<PracticeStage, Item>> = { line1: 'line1', a: 'a', b: 'b', c: 'c', d: 'd', line2: 'line2', e: 'e', f: 'f', g: 'g' };

/** The report of the practice for the plan on the screen (null when no practice runs) */
export function usePracticeReport(): PracticeReport | null {
  const practice = useStore((s) => s.practice);
  const plan = usePlan();
  const ev = useEvaluation();
  return useMemo(() => (practice && plan ? practiceReport(plan, ev, practice) : null), [practice, plan, ev]);
}

/** The suggested name and description of a stage, each with «Copy» */
function Suggestions({ stage }: { stage: PracticeStage }) {
  const { m } = useI18n();
  const x = m.areas.practice;
  const item = ITEM_OF[stage];
  if (!item) return null;
  const rows: Array<{ label: string; text: string }> = [
    { label: x.suggestedName, text: x.names[item] },
    { label: x.suggestedDescription, text: x.descriptions[item] },
  ];
  return (
    <dl className="practice-suggest">
      {rows.map((r) => (
        <div key={r.label} className="practice-suggest-row">
          <dt>{r.label}</dt>
          <dd>
            <span className="practice-suggest-text">{r.text}</span>
            <IconButton icon="contentCopy" label={x.copy({ text: r.text })} className="btn-sm" onClick={() => void copyText(r.text).then((ok) => ok && showSnack(x.copied))} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** What to do now: the title, how, a hint when what was written is not right yet, the suggestions */
function StageBody({ report, stage }: { report: PracticeReport; stage: PracticeStage }) {
  const { m } = useI18n();
  const x = m.areas.practice;
  const hint = report.hints[stage];
  return (
    <div className="practice-stage">
      <p className="practice-stage-title">{x.stages[stage].title}</p>
      <p className="practice-stage-body">{x.stages[stage].body}</p>
      {hint && (
        <p className="practice-warn" role="status">
          <Icon name="info" />
          <span>{x.hints[hint]}</span>
        </p>
      )}
      <Suggestions stage={stage} />
    </div>
  );
}

/** The same instruction inside the windows that hide the panel (the wizard, the editors) */
export function PracticeHint() {
  const { m } = useI18n();
  const report = usePracticeReport();
  if (!report?.current) return null;
  return (
    <section className="practice-hint" aria-label={m.areas.practice.inDialog}>
      <p className="practice-hint-kicker">
        <Icon name="school" />
        <span>
          {m.areas.practice.inDialog} · {m.areas.practice.of({ n: report.completed + 1, total: PRACTICE_STAGES.length })}
        </span>
      </p>
      <StageBody report={report} stage={report.current} />
    </section>
  );
}

export default function Practice() {
  const { m } = useI18n();
  const x = m.areas.practice;
  const compact = useCompact();
  const sessionId = useStore((s) => s.session?.id ?? null);
  const practice = useStore((s) => s.practice);
  const covered = useStore((s) => !!s.dialog || !!s.editor || (compact && s.sheetOpen));
  const report = usePracticeReport();
  const [flash, setFlash] = useState(false);
  const [removing, setRemoving] = useState(false);
  const before = useRef<number | null>(null);

  // A practice left halfway comes back after a reload
  useEffect(() => {
    if (sessionId !== null) restorePractice();
  }, [sessionId]);

  // A part just done: a short glow and a word for screen readers
  const completed = report?.completed ?? 0;
  useEffect(() => {
    if (!report) {
      before.current = null;
      return;
    }
    if (before.current !== null && completed > before.current) {
      setFlash(true);
      announce(report.current ? x.stages[report.current].title : x.done.title);
      const t = window.setTimeout(() => setFlash(false), 1200);
      before.current = completed;
      return () => window.clearTimeout(t);
    }
    before.current = completed;
    return undefined;
  }, [completed, report, x]);

  if (!practice || !report || covered) return null;
  const total = PRACTICE_STAGES.length;
  const current = report.current;
  const collapsed = practice.collapsed;

  const leave = () => confirmAction({ title: x.leaveTitle, message: x.leaveBody, confirm: x.leaveConfirm, onConfirm: stopPractice });
  const remove = () =>
    confirmAction({
      title: x.done.removeTitle,
      message: x.done.removeBody,
      confirm: x.done.remove,
      danger: true,
      onConfirm: async () => {
        const plan = getState().data?.plan;
        if (!plan) return;
        setRemoving(true);
        try {
          const ops: EditOp[] = practiceLines(plan, practice).map((uid) => ({ op: 'line.delete', uid, steps: 'delete', detach: true }));
          const r = ops.length ? await applyEdit(ops, x.done.removed) : { ok: true };
          if (r.ok) stopPractice();
        } finally {
          setRemoving(false);
        }
      },
    });

  return createPortal(
    <aside className={`practice ${collapsed ? 'is-collapsed' : ''} ${flash ? 'is-flash' : ''} ${compact ? 'is-compact' : ''}`} aria-label={x.title}>
      <header className="practice-head">
        <Icon name="school" />
        <button type="button" className="practice-head-text" aria-expanded={!collapsed} onClick={() => setPracticeCollapsed(!collapsed)}>
          <span className="practice-title">{x.title}</span>
          <span className="practice-count">{current ? x.of({ n: report.completed + 1, total }) : x.of({ n: total, total })}</span>
          {collapsed && <span className="practice-peek">{current ? x.stages[current].title : x.done.title}</span>}
        </button>
        <IconButton icon={collapsed ? 'expandLess' : 'expandMore'} label={collapsed ? x.expand : x.collapse} onClick={() => setPracticeCollapsed(!collapsed)} />
        <IconButton icon="close" label={x.leave} onClick={leave} />
      </header>
      <div className="practice-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={report.completed} aria-label={x.checklist}>
        <span style={{ width: `${(report.completed / total) * 100}%` }} />
      </div>
      {!collapsed && (
        <div className="practice-body">
          {current ? (
            <>
              <StageBody report={report} stage={current} />
              <details className="practice-all">
                <summary>{x.checklist}</summary>
                <ol>
                  {PRACTICE_STAGES.map((s) => (
                    <li key={s} className={report.done[s] ? 'is-done' : s === current ? 'is-current' : ''}>
                      <Icon name={report.done[s] ? 'checkCircle' : 'circle'} />
                      <span>{x.stages[s].title}</span>
                    </li>
                  ))}
                </ol>
              </details>
            </>
          ) : (
            <div className="practice-stage">
              <p className="practice-stage-title">
                <Icon name="celebration" /> {x.done.title}
              </p>
              <p className="practice-stage-body">{x.done.body}</p>
              <p className="practice-note">{x.done.again}</p>
              <div className="practice-actions">
                <button type="button" className="btn btn-text btn-sm" onClick={remove} disabled={removing}>
                  <Icon name="del" />
                  {x.done.remove}
                </button>
                <button type="button" className="btn btn-filled btn-sm" onClick={stopPractice} disabled={removing}>
                  <Icon name="check" />
                  {x.done.keep}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </aside>,
    document.body,
  );
}
