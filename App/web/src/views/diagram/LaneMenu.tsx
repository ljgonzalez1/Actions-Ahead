import { priorityLabel } from '../../i18n/v8.ts';
import { LINE_PRIORITIES } from '@plan/config';
import { setArchived, setCancelled, setPriority, toggleCollapse } from '../../app/edits.ts';
import { useEvaluation, usePlan } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { confirmAction, openDialog, openEditor } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Menu, type MenuItem } from '../ui/Menu.tsx';

/** Menu of a line: add a step, edit, files, tabs, priority, collapse, archive, cancel or delete */
export function LaneMenu({ uid, x, y, onClose }: { uid: string; x: number; y: number; onClose: () => void }) {
  const { m, locale } = useI18n();
  const plan = usePlan();
  const ev = useEvaluation();
  const collapsed = useStore((s) => s.lines[uid]?.collapsed ?? false);
  const files = useStore((s) => s.attachments.filter((a) => a.owner === uid).length);
  const lane = plan?.lanes.find((l) => l.uid === uid);
  const le = lane ? ev?.lanes[lane.id] : undefined;
  if (!plan || !lane || !le) return null;
  const priority = lane.priority;
  const items: MenuItem[] = [
    { icon: 'wand', label: m.diagram.addStep, onSelect: () => openDialog({ kind: 'wizard', mode: 'step', line: uid }) },
    { icon: 'edit', label: m.diagram.editLine, onSelect: () => openEditor({ kind: 'line', uid }) },
    { icon: 'attachFile', label: files ? `${m.attachments.title} (${files})` : m.attachments.title, onSelect: () => openEditor({ kind: 'line', uid, tab: 'files' }) },
    { icon: 'folder', label: m.tabs.assign, onSelect: () => openDialog({ kind: 'lineTabs', lineUid: uid }) },
    { icon: collapsed ? 'expandMore' : 'expandLess', label: collapsed ? m.diagram.expand : m.diagram.collapse, onSelect: () => void toggleCollapse(uid) },
    ...LINE_PRIORITIES.map(
      (p, i): MenuItem => ({ icon: 'flag', label: priorityLabel(m, locale, p), checked: priority === p, divider: i === 0, onSelect: () => void setPriority(uid, p) }),
    ),
    lane.archived
      ? { icon: 'unarchive', label: m.diagram.unarchive, onSelect: () => void setArchived(uid, false), divider: true }
      : { icon: 'archive', label: m.diagram.archive, disabled: !le.canArchive, hint: le.canArchive ? undefined : m.lines.cannotArchive, onSelect: () => void setArchived(uid, true), divider: true },
    lane.cancelled
      ? { icon: 'refresh', label: m.diagram.uncancelLine, onSelect: () => void setCancelled(uid, false) }
      : {
          icon: 'cancel',
          label: m.diagram.cancelLine,
          disabled: le.status === 'completed',
          onSelect: () => confirmAction({ title: m.lines.cancelTitle({ name: lane.name }), message: m.lines.cancelBody, confirm: m.lines.cancelConfirm, danger: true, onConfirm: () => void setCancelled(uid, true) }),
        },
    { icon: 'del', label: m.common.delete, danger: true, onSelect: () => openDialog({ kind: 'deleteLine', uid }) },
  ];
  return <Menu anchor={{ x, y }} label={m.diagram.lineMenu({ name: lane.name })} title={lane.name} items={items} onClose={onClose} />;
}
