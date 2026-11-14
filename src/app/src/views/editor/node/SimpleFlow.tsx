import type { CompiledPlan } from '@plan/core';
import { useI18n } from '../../../i18n/index.ts';
import { ScrollRow } from '../../ui/ScrollRow.tsx';
import { Icon } from '../../ui/Icon.tsx';
import { dateToDoc } from '../model.ts';
import type { DraftProblem, NodeDraft } from '../draft/draft.ts';
import { FIELD_PLACE, SIMPLE_STAGES, type EditorSession, type SimpleStage } from '../draft/session.ts';
import {
  AmountFields,
  ChecklistFields,
  DateFields,
  DecisionFields,
  DetailFields,
  Extra,
  FieldGroup,
  FileFields,
  groupPath,
  KeyField,
  LocationFields,
  MoreFields,
  PriorityField,
  RequirementFields,
  RuleFields,
  TitleTypeFields,
  type FieldsProps,
} from './fields.tsx';

/**
 * AP2_EDITOR_SIMPLE: the guided mode (the default). One question per stage — what it is, where it
 * goes, what it is like, what it depends on — and a review before saving. The stages can be visited
 * in any order and nothing typed is lost going back; what is missing is said at its stage once the
 * stage was left (or on «Save»). Complex cases (a decision of several routes inside a sub-box, a date
 * counted in business days, a payment that blocks a line) are reached step by step: the options that
 * apply appear with the answers, and the rest stays under «More options» (nothing is out of reach).
 */

export function SimpleStepper({ session, onStage, mark }: { session: EditorSession; onStage: (s: SimpleStage) => void; mark: (s: SimpleStage) => 'error' | 'warning' | null }) {
  const { m } = useI18n();
  const x = m.areas.editor.stages;
  const index = SIMPLE_STAGES.indexOf(session.stage);
  return (
    <ScrollRow as="ol" className="wizard-steps" aria-label={m.wizard.progress}>
      {SIMPLE_STAGES.map((s, i) => {
        const mk = mark(s);
        return (
          <li key={s}>
            <button type="button" className={`wizard-step ${s === session.stage ? 'is-current' : i < index ? 'is-done' : ''} ${mk ? `has-${mk}` : ''}`} aria-current={s === session.stage ? 'step' : undefined} onClick={() => onStage(s)}>
              <span className="wizard-dot">{mk === 'error' ? <Icon name="error" /> : i < index ? <Icon name="check" /> : i + 1}</span>
              <span className="wizard-step-label">{x.names[s]}</span>
              {mk && <span className="sr-only">{mk === 'error' ? m.areas.editor.review.hasErrors : m.areas.editor.review.hasWarnings}</span>}
            </button>
          </li>
        );
      })}
    </ScrollRow>
  );
}

export function SimpleFlow(p: FieldsProps & { session: EditorSession; onStage: (s: SimpleStage) => void; problems: readonly DraftProblem[]; issueTexts: readonly string[] }) {
  const { m } = useI18n();
  const x = m.areas.editor.stages;
  const { d, session } = p;
  const props: FieldsProps = { d: p.d, set: p.set, ctx: p.ctx, err: p.err, guided: true };
  return (
    <div className="wizard-body">
      <h3 className="wizard-question">{x.questions[session.stage]}</h3>
      <p className="field-hint">{x.hints[session.stage]}</p>
      {session.stage === 'type' && (
        <div className="form-grid">
          <TitleTypeFields {...props} />
        </div>
      )}
      {session.stage === 'location' && (
        <div className="form-grid">
          <LocationFields {...props} />
        </div>
      )}
      {session.stage === 'properties' && (
        <div className="stack">
          {d.type === 'decision' && (
            <FieldGroup title={m.editor.sections.options} id="g-options">
              <DecisionFields {...props} />
            </FieldGroup>
          )}
          <FieldGroup title={m.editor.sections.dates} id="g-dates">
            <DateFields {...props} />
          </FieldGroup>
          {d.type !== 'decision' && d.type !== 'note' && (
            <FieldGroup title={m.areas.editor.sections.amounts} id="g-amounts">
              <AmountFields {...props} />
            </FieldGroup>
          )}
          <FieldGroup title={m.priority.label} id="g-priority">
            <PriorityField {...props} />
          </FieldGroup>
          <FieldGroup>
            <Extra guided>
              <ChecklistFields {...props} />
              <DetailFields {...props} />
              <FileFields {...props} />
              <MoreFields {...props} />
              <KeyField {...props} />
            </Extra>
          </FieldGroup>
        </div>
      )}
      {session.stage === 'requirements' && (
        <div className="stack">
          <FieldGroup>
            <RequirementFields {...props} />
          </FieldGroup>
          {d.type !== 'note' && (
            <FieldGroup title={m.areas.editor.sections.rules} hint={m.areas.editor.rules.intro} id="g-rules">
              <RuleFields {...props} />
            </FieldGroup>
          )}
        </div>
      )}
      {session.stage === 'review' && <Review plan={p.ctx.plan} d={d} groups={p.ctx.doc.groups ?? []} problems={p.problems} issueTexts={p.issueTexts} onStage={p.onStage} />}
    </div>
  );
}

/** What will be saved, by stage, with a way back to each one; what is missing or contradictory */
function Review({ plan, d, groups, problems, issueTexts, onStage }: { plan: CompiledPlan; d: NodeDraft; groups: Parameters<typeof groupPath>[0]; problems: readonly DraftProblem[]; issueTexts: readonly string[]; onStage: (s: SimpleStage) => void }) {
  const { m } = useI18n();
  const x = m.areas.editor.review;
  const lane = plan.lanes.find((l) => l.uid === d.line);
  const date = dateToDoc(d.date);
  const rows: Array<{ stage: SimpleStage; label: string; value: string }> = [
    { stage: 'type', label: m.editor.title, value: d.title || '—' },
    { stage: 'type', label: m.editor.type, value: m.stepTypes[d.type].name },
    { stage: 'location', label: m.editor.line, value: lane?.name ?? '—' },
    { stage: 'location', label: m.areas.editor.group.label, value: d.newGroup.on ? d.newGroup.name || '—' : d.group ? groupPath(groups, d.group) : m.areas.editor.group.none },
    { stage: 'properties', label: m.priority.label, value: d.priority === 'inherit' ? m.areas.editor.priority.inherit({ level: m.priority.names[lane?.priority ?? 'normal'] }) : m.priority.names[d.priority] },
    { stage: 'properties', label: m.editor.date, value: date ? (Array.isArray(date) ? date.join('; ') : date) + (d.dateRange && dateToDoc(d.dateTo) ? ` → ${String(dateToDoc(d.dateTo))}` : '') : m.editor.dateNone },
    ...(d.type === 'decision'
      ? [
          {
            stage: 'properties' as const,
            label: m.editor.options,
            value: `${
              d.options
                .filter((o) => o.name.trim())
                .map((o) => o.name)
                .join(', ') || '—'
            } · ${d.selection === 'multiple' ? m.areas.editor.decisionEdit.multiple : m.areas.editor.decisionEdit.single}`,
          },
        ]
      : []),
    ...(d.money.on ? [{ stage: 'properties' as const, label: m.areas.editor.amounts.amount, value: `${d.money.amount} ${d.money.currency}` }] : []),
    ...(d.quantity.on && !d.money.on ? [{ stage: 'properties' as const, label: m.areas.editor.amounts.required, value: `${d.quantity.required} ${d.quantity.unit}` }] : []),
    {
      stage: 'requirements',
      label: m.editor.requires,
      value:
        d.req.mode === 'text'
          ? d.req.text || '—'
          : d.req.items
              .filter((i) => i.step)
              .map((i) => plan.nodes[i.step]?.title ?? i.step)
              .join(d.req.mode === 'any' ? ` ${m.areas.editor.explain.or} ` : ', ') || '—',
    },
    ...(d.blocks.on ? [{ stage: 'requirements' as const, label: m.areas.editor.rules.blocksOn, value: String(d.blocks.targets.length) }] : []),
  ];
  return (
    <div className="stack">
      <dl className="ed-review">
        {rows.map((r, i) => (
          <div key={i} className="ed-review-row">
            <dt>{r.label}</dt>
            <dd>{r.value}</dd>
            <button type="button" className="btn btn-text btn-sm" onClick={() => onStage(r.stage)} aria-label={x.changeIt({ what: r.label })}>
              {x.change}
            </button>
          </div>
        ))}
      </dl>
      {problems.length === 0 && issueTexts.length === 0 ? (
        <p className="callout callout-ok" role="status">
          <Icon name="checkCircle" />
          {x.ready}
        </p>
      ) : (
        <ul className="issue-list" aria-label={x.toFix}>
          {problems.map((pr, i) => (
            <li key={`p${i}`} className={pr.severity === 'error' ? 'issue-error' : 'issue-warning'}>
              <Icon name={pr.severity === 'error' ? 'error' : 'warning'} />
              <span className="flex-1">{m.areas.editor.problems[pr.code](pr.params)}</span>
              <button type="button" className="btn btn-text btn-sm" onClick={() => onStage(FIELD_PLACE[pr.field].stage)}>
                {x.change}
              </button>
            </li>
          ))}
          {issueTexts.map((t, i) => (
            <li key={`i${i}`} className="issue-warning">
              <Icon name="warning" />
              <span className="flex-1">{t}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
