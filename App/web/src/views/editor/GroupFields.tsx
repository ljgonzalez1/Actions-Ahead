import { PLAN_LIMITS } from '@plan/config';
import type { CompiledPlan } from '@plan/core';
import type { StepDoc } from '@plan/core/file';
import { groupMessages } from '@plan/i18n';
import { useI18n } from '../../i18n/index.ts';
import { SelectField, Switch, TextField } from '../ui/Field.tsx';

export interface GroupDraft {
  container: boolean;
  parent: string;
  order: string;
}

export function groupDraftOf(group?: StepDoc['group']): GroupDraft {
  return { container: !!group?.container, parent: group?.parent ?? '', order: group?.order === undefined ? '' : String(group.order) };
}

export function groupDocumentOf(draft: GroupDraft, allowContainer: boolean): StepDoc['group'] {
  const container = allowContainer && draft.container;
  if (!container && !draft.parent && !draft.order) return undefined;
  return {
    ...(container ? { container: true } : {}),
    ...(draft.parent ? { parent: draft.parent } : {}),
    ...(draft.order ? { order: Number(draft.order) } : {}),
  };
}

interface Props {
  draft: GroupDraft;
  onChange: (draft: GroupDraft) => void;
  plan: CompiledPlan | null;
  laneUid: string;
  nodeId?: string | null;
  allowContainer: boolean;
  error?: string | null;
}

export function GroupFields({ draft, onChange, plan, laneUid, nodeId, allowContainer, error }: Props) {
  const { locale } = useI18n();
  const text = groupMessages(locale);
  const lane = plan?.lanes.find((item) => item.uid === laneUid);
  const excluded = new Set<string>(nodeId ? [nodeId] : []);
  for (const key of excluded) for (const child of plan?.groups?.children[key] ?? []) excluded.add(child);
  const options = [{ value: '', label: text.top }];
  if (lane) for (const key of Object.keys(plan?.groups?.children ?? {})) {
    const node = plan?.nodes[key];
    if (node?.lane === lane.id && !excluded.has(key)) options.push({ value: node.uid, label: node.title });
  }
  if (!allowContainer && options.length === 1 && !draft.parent && !draft.order && !error) return null;
  return (
    <fieldset className="stack-sm span-2">
      <legend className="field-label">{text.name}</legend>
      {allowContainer && <Switch label={text.container} checked={draft.container} onChange={(container) => onChange({ ...draft, container })} />}
      <SelectField label={text.parent} value={draft.parent} options={options} onChange={(parent) => onChange({ ...draft, parent })} error={error} />
      {(draft.parent || draft.order) && <TextField label={text.position} type="number" min={0} max={PLAN_LIMITS.steps} step={1} value={draft.order} onChange={(order) => onChange({ ...draft, order })} />}
    </fieldset>
  );
}
