import type { CompiledPlan, Evaluation, PlanNode } from '@plan/core';
import { groupMessages, navigationMessages } from '@plan/i18n';
import { useStore } from '../../app/store.ts';
import { openNode, toggleDiagramGroup } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { statusIcon } from '../../lib/describe.ts';
import { Icon } from '../ui/Icon.tsx';

export function GroupNavigation({ plan, ev, node }: { plan: CompiledPlan; ev: Evaluation; node: PlanNode }) {
  const { locale, fmt } = useI18n();
  const folded = useStore((state) => state.device.diagram?.foldedGroups.includes(node.uid) ?? false);
  const groups = plan.groups;
  const parent = groups?.parents[node.id];
  const members = groups?.children[node.id];
  if (!groups || (!parent && !members)) return null;
  const text = groupMessages(locale);
  const path: string[] = [];
  for (let key = parent; key; key = groups.parents[key]) path.push(key);
  path.reverse();
  const progress = ev.nodes[node.id]?.groupProgress;
  return (
    <section className="sheet-section" aria-label={text.name}>
      {path.length > 0 && (
        <nav className="chip-row" aria-label={text.parent}>
          {path.map((key) => <button key={key} type="button" className="btn btn-text btn-sm" onClick={() => openNode(key, { zoom: true })}><Icon name="folder" /> {plan.nodes[key]?.title ?? key}</button>)}
        </nav>
      )}
      {!!members?.length && <button type="button" className="btn btn-text btn-sm" aria-expanded={!folded} onClick={() => toggleDiagramGroup(node.uid)}>
        <Icon name={folded ? 'expandMore' : 'expandLess'} />
        {folded ? navigationMessages(locale).expandGroup : navigationMessages(locale).collapseGroup}
      </button>}
      {members && (
        <details className="stack-sm">
          <summary className="sheet-section-title">
            {text.members} {progress ? <span className="checklist-count">{fmt.number(progress.done)} / {fmt.number(progress.total)}</span> : null}
          </summary>
          {!members.length && <p className="field-hint">{text.empty}</p>}
          {members.map((id) => {
            const member = plan.nodes[id];
            const state = ev.nodes[id];
            if (!member || !state) return null;
            return <button key={id} type="button" className="btn btn-text w-full" onClick={() => openNode(id, { zoom: true })}>
              <Icon name={member.group?.container ? 'folder' : statusIcon(member.kind, state)} /> {member.title}
            </button>;
          })}
        </details>
      )}
    </section>
  );
}
