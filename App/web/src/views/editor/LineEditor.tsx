import { priorityLabel } from '../../i18n/v8.ts';
import { DEFAULT_LINE_PRIORITY, HUE_CHOICES, LINE_KEY_MAX, LINE_PRIORITIES, PLAN_LIMITS, type LinePriority } from '@plan/config';
import type { EditOp, LinePatch } from '@plan/core/edit';
import type { LineFields } from '@plan/core/file';
import { useMemo, useState } from 'react';
import { AttachmentList } from '../attachments/AttachmentList.tsx';
import { applyEdit } from '../../app/editing.ts';
import { moveLine } from '../../app/edits.ts';
import { usePlan } from '../../app/plan.ts';
import { none, useStore } from '../../app/store.ts';
import { closeEditor, openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { swatch } from '../../lib/colors.ts';
import { isIconName } from '../../lib/icons.ts';
import { issueText } from '../../lib/issues.ts';
import { cleanLine, cleanText } from '../../lib/sanitize.ts';
import { SelectField, Switch, TextField } from '../ui/Field.tsx';
import { Icon } from '../ui/Icon.tsx';
import { IconButton } from '../ui/IconButton.tsx';
import { same } from './model.ts';
import { EditorShell } from './Shell.tsx';
import { issueField, useEditCheck } from './useEditCheck.ts';
import { MarkdownField } from './inputs.tsx';
import { GroupManager } from './GroupManager.tsx';
import { groupLabels } from '../../lib/groupLabels.ts';

interface Form {
  name: string;
  key: string;
  description: string;
  goal: string;
  color: string;
  priority: LinePriority;
  archived: boolean;
  cancelled: boolean;
}

type Fields = Partial<LineFields>;

function toFields(f: Form): Fields {
  return {
    name: cleanLine(f.name, PLAN_LIMITS.title),
    id: f.key ? cleanLine(f.key, LINE_KEY_MAX).toUpperCase() : undefined,
    description: cleanText(f.description, PLAN_LIMITS.description) || undefined,
    goal: f.goal || undefined,
    color: f.color || undefined,
    priority: f.priority === DEFAULT_LINE_PRIORITY ? undefined : f.priority,
    archived: f.archived || undefined,
    cancelled: f.cancelled || undefined,
  };
}

type Tab = 'basics' | 'groups' | 'files';

/** Name, key, description, goal, colour, priority, tabs, place and state of a line, and its files */
export function LineEditor({ uid, initialTab }: { uid: string; initialTab?: Tab }) {
  const { m, locale } = useI18n();
  const e = m.editor;
  const plan = usePlan();
  const line = useStore((s) => s.data?.document.lines.find((l) => l.uid === uid));
  const tabs = useStore((s) => s.tabs);
  const lineTabs = useStore((s) => s.lineTabs[uid] ?? none<string>());
  const fileCount = useStore((s) => s.attachments.filter((a) => a.owner === uid).length);
  const [tab, setTab] = useState<Tab>(initialTab ?? 'basics');
  const lane = plan?.lanes.find((l) => l.uid === uid);
  const [initial] = useState<Form>(() => ({
    name: line?.name ?? '',
    key: line?.id ?? '',
    description: line?.description ?? '',
    goal: line?.goal ?? '',
    color: line?.color === undefined ? '' : String(line.color),
    priority: line?.priority ?? DEFAULT_LINE_PRIORITY,
    archived: !!line?.archived,
    cancelled: !!line?.cancelled,
  }));
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));
  const before = useMemo(() => toFields(initial), [initial]);
  const after = useMemo(() => toFields(form), [form]);

  const ops = useMemo((): EditOp[] | null => {
    if (!after.name) return null;
    const patch: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof Fields>) if (!same(before[k], after[k])) patch[k] = after[k] ?? null;
    return Object.keys(patch).length ? [{ op: 'line.update', uid, set: patch as LinePatch }] : null;
  }, [after, before, uid]);
  const { issues, blocking, checking } = useEditCheck(ops);
  const errorOf = (...fields: string[]): string | null => {
    const hit = blocking.find((i) => fields.includes(issueField(i) ?? ''));
    return hit ? issueText(hit) : null;
  };

  if (!plan || !line || !lane) return null;
  const steps = plan.topo.filter((k) => plan.nodes[k]?.lane === lane.id && plan.nodes[k]?.kind !== 'note');
  const visible = plan.lanes.filter((l) => !l.synthetic && !l.archived);
  const pos = visible.findIndex((l) => l.uid === uid);
  const inTabs = tabs.filter((t) => lineTabs.includes(t.uid));

  const save = async () => {
    if (!ops) return;
    setBusy(true);
    const r = await applyEdit(ops, e.saved);
    setBusy(false);
    if (r.ok) closeEditor();
  };

  return (
    <EditorShell
      title={e.editLine}
      icon="edit"
      tabs={[
        { id: 'basics', label: e.sections.basics, icon: 'editNote', errors: blocking.length },
        { id: 'groups', label: groupLabels(locale).title, icon: 'folder', count: line?.groups?.length ?? 0 },
        { id: 'files', label: e.sections.files, icon: 'attachFile', count: fileCount },
      ]}
      tab={tab}
      onTab={(id) => setTab(id === 'files' ? 'files' : id === 'groups' ? 'groups' : 'basics')}
      dirty={!!ops}
      busy={busy}
      checking={checking}
      issues={issues}
      blocking={blocking.length}
      onSave={() => void save()}
      extraActions={<IconButton icon="del" label={m.common.delete} onClick={() => openDialog({ kind: 'deleteLine', uid })} className="text-error" />}
    >
      {tab === 'groups' && <GroupManager lineUid={uid} />}
      {tab === 'files' && <AttachmentList owner={uid} ownerKind="line" title={form.name || line.name} />}
      <div className="form-grid" hidden={tab !== 'basics'}>
        <TextField label={e.lineName} value={form.name} onChange={(v) => set({ name: v })} required autoFocus maxLength={PLAN_LIMITS.title} error={errorOf('name')} />
        <TextField
          label={e.lineKey}
          value={form.key}
          onChange={(v) => set({ key: v.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
          hint={e.lineKeyHint}
          maxLength={LINE_KEY_MAX}
          spellCheck={false}
          error={errorOf('id')}
        />
        <MarkdownField label={e.lineDescription} value={form.description} onChange={(v) => set({ description: v })} rows={3} className="span-2" maxLength={PLAN_LIMITS.description} />
        <SelectField
          label={e.lineGoal}
          value={form.goal}
          onChange={(v) => set({ goal: v })}
          options={[{ value: '', label: e.lineGoalAuto }, ...steps.map((k) => ({ value: k, label: plan.nodes[k]?.title ?? k }))]}
          error={errorOf('goal')}
        />
        <SelectField label={m.priority.label} hint={m.priority.hint} value={form.priority} onChange={(v) => set({ priority: v })} options={LINE_PRIORITIES.map((p) => ({ value: p, label: priorityLabel(m, locale, p) }))} />
        <fieldset className="span-2 field">
          <legend className="field-label">{e.lineColor}</legend>
          <div className="swatches" role="radiogroup" aria-label={e.lineColor}>
            <button type="button" role="radio" aria-checked={!form.color} className="swatch swatch-auto" title={e.autoColor} aria-label={e.autoColor} onClick={() => set({ color: '' })}>
              <Icon name="palette" />
            </button>
            {HUE_CHOICES.map((c) => (
              <button key={c.color} type="button" role="radio" aria-checked={form.color === c.color} className="swatch" title={m.colors[c.color]} aria-label={m.colors[c.color]} style={{ background: swatch(c.hue, 0.15) }} onClick={() => set({ color: c.color })}>
                {form.color === c.color && <Icon name="check" />}
              </button>
            ))}
          </div>
          {/* The colour of goals is never a line's (APP_COLOR_OBJETIVO) */}
          <p className="field-hint goal-color-note">
            <span className="swatch-mini goal-swatch" aria-hidden="true" />
            {e.goalColorNote}
          </p>
        </fieldset>
        <div className="span-2 field">
          <span className="field-label">{m.tabs.title}</span>
          <div className="chip-row">
            {inTabs.map((t) => (
              <span key={t.uid} className="chip chip-static">
                <Icon name={isIconName(t.icon) ? t.icon : 'folder'} />
                {t.name}
              </span>
            ))}
            {!inTabs.length && <span className="muted small">{m.tabs.onlyMain}</span>}
            <button type="button" className="btn btn-tonal btn-sm" onClick={() => openDialog({ kind: 'lineTabs', lineUid: uid })}>
              <Icon name="folder" />
              {m.tabs.choose}
            </button>
          </div>
        </div>
        <div className="span-2 field">
          <span className="field-label">{e.lineOrder}</span>
          <div className="chip-row">
            <button type="button" className="btn btn-tonal btn-sm" disabled={pos <= 0} onClick={() => void moveLine(uid, -1)}>
              <Icon name="chevronLeft" />
              {e.moveLeft}
            </button>
            <button type="button" className="btn btn-tonal btn-sm" disabled={pos < 0 || pos >= visible.length - 1} onClick={() => void moveLine(uid, 1)}>
              {e.moveRight}
              <Icon name="chevronRight" />
            </button>
          </div>
        </div>
        <Switch label={e.archived} hint={e.archivedHint} checked={form.archived} onChange={(v) => set({ archived: v })} />
        <Switch label={e.cancelled} hint={e.cancelledHint} checked={form.cancelled} onChange={(v) => set({ cancelled: v })} />
      </div>
    </EditorShell>
  );
}
