import { useEvaluation, usePlan } from '../../../app/plan.ts';
import { useI18n } from '../../../i18n/index.ts';
import { StepState } from '../../sheet/StepState.tsx';
import type { AdvancedSection } from '../draft/session.ts';
import { AmountFields, ChecklistFields, DateFields, DecisionFields, DetailFields, FieldGroup, FileFields, KeyField, LocationFields, MoreFields, PriorityField, RequirementFields, RuleFields, TitleTypeFields, type FieldsProps } from './fields.tsx';

/**
 * AP2_EDITOR_AVANZADO: the direct mode. The same groups of fields as the guided mode, organised in
 * sections by function (basics, connections, dates, options, amounts, rules, checklist, details,
 * files, more, state) with direct access to relations, dates and the state of the step; errors are
 * shown next to their fields and every section tab counts its own.
 */
export function AdvancedForm(p: FieldsProps & { section: AdvancedSection }) {
  const { m } = useI18n();
  const props: FieldsProps = { d: p.d, set: p.set, ctx: p.ctx, err: p.err, guided: false };
  const plan = usePlan();
  const ev = useEvaluation();
  switch (p.section) {
    case 'basics':
      return (
        <div className="stack">
          <FieldGroup>
            <TitleTypeFields {...props} />
          </FieldGroup>
          <FieldGroup title={m.areas.editor.stages.names.location} id="g-where">
            <LocationFields {...props} />
            <KeyField {...props} />
          </FieldGroup>
          <FieldGroup>
            <PriorityField {...props} />
          </FieldGroup>
        </div>
      );
    case 'connections':
      return (
        <FieldGroup>
          <RequirementFields {...props} />
        </FieldGroup>
      );
    case 'dates':
      return (
        <FieldGroup>
          <DateFields {...props} />
        </FieldGroup>
      );
    case 'options':
      return (
        <FieldGroup hint={m.stepTypes.decision.hint}>
          <DecisionFields {...props} />
        </FieldGroup>
      );
    case 'amounts':
      return (
        <FieldGroup>
          <AmountFields {...props} />
        </FieldGroup>
      );
    case 'rules':
      return (
        <FieldGroup hint={m.areas.editor.rules.intro}>
          <RuleFields {...props} />
        </FieldGroup>
      );
    case 'checklist':
      return (
        <FieldGroup>
          <ChecklistFields {...props} />
        </FieldGroup>
      );
    case 'details':
      return (
        <FieldGroup>
          <DetailFields {...props} />
        </FieldGroup>
      );
    case 'files':
      return <FileFields {...props} />;
    case 'advanced':
      return (
        <FieldGroup>
          <MoreFields {...props} />
        </FieldGroup>
      );
    case 'state': {
      // The same commands as the step's menu and sheet (AP2_HACIENDO_UI, AP2_FORZAR_ESTADO)
      const key = p.ctx.plan.uidToId[p.d.uid];
      const node = key && plan ? plan.nodes[key] : undefined;
      if (!node || !plan || !ev) return <p className="muted">{m.areas.editor.stateAfterSave}</p>;
      return (
        <div className="stack">
          <p className="field-hint">{m.areas.editor.stateHint}</p>
          <StepState plan={plan} ev={ev} node={node} />
        </div>
      );
    }
  }
}
