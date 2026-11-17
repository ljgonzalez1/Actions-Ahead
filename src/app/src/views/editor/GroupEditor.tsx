import { previewGroupDelete } from '@plan/core';
import { useMemo, useState } from 'react';
import { applyEdit } from '../../app/editing.ts';
import { useEvaluation, usePlan } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { closeEditor, confirmAction } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { SelectField, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { buildGroupCommand, groupDraftOf, listPlacements, listSiblings, previewPlacement, validateGroupDraft, type GroupDraft } from './draft/groups.ts';
import { groupPath } from './node/fields.tsx';
import { EditorShell } from './Shell.tsx';
import { useEditCheck } from './useEditCheck.ts';
import { GROUP_LIMITS } from '@plan/config';

/**
 * REQ_SUBGOAL_EDITOR: a box (group) of steps and sub-boxes: its name, the box that contains it (a
 * preview says where it will be and at which position), its place among its siblings, and its
 * explicit deletion (its content moves to its parent). The same form for both modes: it has few
 * fields, and the steps choose their box from the node editor in either mode.
 */
export function GroupEditor({ uid, parent }: { uid: string | null; parent: string | null }) {
  const { m } = useI18n();
  const x = m.areas.editor.groupEditor;
  const plan = usePlan();
  const doc = useStore((s) => s.data?.document ?? null);
  const ev = useEvaluation();
  const ctx = useMemo(() => (plan && doc ? { plan, doc, ev } : null), [plan, doc, ev]);
  const [initial] = useState<GroupDraft | null>(() => (ctx ? groupDraftOf(ctx, uid, parent) : null));
  const [d, setD] = useState<GroupDraft | null>(initial);
  const [busy, setBusy] = useState(false);
  const ops = useMemo(() => (ctx && d ? buildGroupCommand(ctx, d, d.kind === 'edit' ? initial : null) : null), [ctx, d, initial]);
  const { issues, blocking, checking } = useEditCheck(ops);
  if (!ctx || !d || !initial) return null;
  const groups = ctx.doc.groups ?? [];
  const problems = validateGroupDraft(ctx, d);
  const placement = previewPlacement(ctx, d);
  const siblings = listSiblings(ctx.doc, d.parent).filter((s) => s.uid !== d.uid);
  const placements = listPlacements(ctx, d.uid);
  const key = groups.find((g) => g.uid === d.uid)?.id ?? null;
  const contents = key ? previewGroupDelete(ctx.plan, key) : null;

  const save = async () => {
    if (!ops) return;
    setBusy(true);
    const r = await applyEdit(ops, m.editor.saved);
    setBusy(false);
    if (r.ok) closeEditor();
  };
  const remove = () => {
    if (!key || !contents) return;
    const where = contents.target ? (groups.find((g) => g.id === contents.target)?.name ?? contents.target) : x.topLevel;
    confirmAction({
      title: x.deleteTitle({ name: d.name }),
      message: x.deleteHint({ steps: contents.steps.length, n: contents.subgroups.length, where }),
      confirm: m.common.delete,
      danger: true,
      onConfirm: async () => {
        const r = await applyEdit([{ op: 'group.delete', uid: d.uid }], m.editor.saved);
        if (r.ok) closeEditor();
      },
    });
  };

  return (
    <EditorShell
      title={d.kind === 'create' ? x.newTitle : x.editTitle}
      icon="folder"
      tabs={[]}
      tab=""
      onTab={() => undefined}
      header={<span />}
      dirty={ops !== null}
      busy={busy}
      checking={checking}
      issues={issues}
      blocking={blocking.length + problems.length}
      onSave={() => void save()}
      extraActions={d.kind === 'edit' && contents ? <IconButton icon="del" label={m.common.delete} onClick={remove} className="text-error" /> : undefined}
    >
      <div className="form-grid">
        <TextField label={x.name} value={d.name} onChange={(v) => setD({ ...d, name: v })} maxLength={GROUP_LIMITS.name} required autoFocus error={problems.includes('name-missing') ? x.nameMissing : null} className="span-2" />
        <TextField label={m.editor.description} value={d.description} onChange={(v) => setD({ ...d, description: v })} className="span-2" />
        <SelectField
          label={x.parent}
          value={d.parent}
          onChange={(v) => setD({ ...d, parent: v, position: listSiblings(ctx.doc, v).filter((s) => s.uid !== d.uid).length })}
          options={placements.filter((p) => p.allowed).map((p) => ({ value: p.value, label: p.value ? groupPath(groups, p.value) : x.topLevel }))}
          hint={x.parentHint}
          error={problems.includes('cycle') ? x.cycle : null}
        />
        <div className="field">
          <span className="field-label">{x.position}</span>
          <div className="chip-row">
            <button type="button" className="btn btn-outlined btn-sm" disabled={d.position <= 0} onClick={() => setD({ ...d, position: Math.max(0, d.position - 1) })} aria-label={x.earlier}>
              <Icon name="arrowUp" />
              {x.earlier}
            </button>
            <button type="button" className="btn btn-outlined btn-sm" disabled={d.position >= siblings.length} onClick={() => setD({ ...d, position: Math.min(siblings.length, d.position + 1) })} aria-label={x.later}>
              <Icon name="arrowDown" />
              {x.later}
            </button>
          </div>
        </div>
        <p className="callout callout-outline span-2" role="status">
          <Icon name="folderOpen" />
          {x.preview({ path: placement.path.join(' › '), position: placement.position, of: placement.of })}
        </p>
        {contents && (contents.steps.length > 0 || contents.subgroups.length > 0) && (
          <p className="field-hint span-2">
            {x.contents({ steps: contents.steps.length, n: contents.subgroups.length })}
            {contents.steps.length > 0 &&
              `: ${contents.steps
                .slice(0, 5)
                .map((s) => ctx.plan.nodes[s]?.title ?? s)
                .join(', ')}`}
          </p>
        )}
      </div>
    </EditorShell>
  );
}
