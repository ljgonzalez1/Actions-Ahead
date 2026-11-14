import { priorityLabel } from '../../i18n/v8.ts';
import { LINE_PRIORITIES } from '@plan/config';
import { setArchived, setCancelled, setPriority, toggleCollapse } from '../../app/edits.ts';
import { useEvaluation, usePlan } from '../../app/plan.ts';
import { useStore } from '../../app/store.ts';
import { confirmAction, openDialog, openEditor } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Menu, type MenuItem } from '../ui/Menu.tsx';

/** AP2_ORDEN_FLECHAS: moving the line one place in the order of this device (disabled at the ends) */
export interface LaneMoves {
  left: boolean;
  right: boolean;
  move: (dir: -1 | 1) => void;
}

/**
 * Menu of a line (AP2_MENU_LINEA): add a step (here: with the line chosen and the step above the
 * pointer proposed as its requirement), edit, files, tabs, move left/right, priority, collapse or
 * extend, archive, cancel or delete
 */
export function LaneMenu({ uid, x, y, onClose, onCreate, moves, returnFocus }: { uid: string; x: number; y: number; onClose: () => void; onCreate?: () => void; moves?: LaneMoves; returnFocus?: HTMLElement | null }) {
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
    ...(onCreate ? [{ icon: 'addCircle', label: m.areas.diagram.lane.createHere, onSelect: onCreate } satisfies MenuItem] : []),
    { icon: 'wand', label: m.diagram.addStep, onSelect: () => openDialog({ kind: 'wizard', mode: 'step', line: uid }) },
    { icon: 'edit', label: m.diagram.editLine, onSelect: () => openEditor({ kind: 'line', uid }) },
    { icon: 'attachFile', label: files ? `${m.attachments.title} (${files})` : m.attachments.title, onSelect: () => openEditor({ kind: 'line', uid, tab: 'files' }) },
    { icon: 'folder', label: m.tabs.assign, onSelect: () => openDialog({ kind: 'lineTabs', lineUid: uid }) },
    { icon: collapsed ? 'expandMore' : 'expandLess', label: collapsed ? m.diagram.expand : m.diagram.collapse, onSelect: () => void toggleCollapse(uid) },
    ...(moves
      ? [
          { icon: 'arrowBack', label: m.areas.diagram.lane.moveLeft, disabled: !moves.left, hint: moves.left ? undefined : m.areas.diagram.lane.firstAlready, onSelect: () => moves.move(-1), divider: true },
          { icon: 'arrowForward', label: m.areas.diagram.lane.moveRight, disabled: !moves.right, hint: moves.right ? undefined : m.areas.diagram.lane.lastAlready, onSelect: () => moves.move(1) },
        ] satisfies MenuItem[]
      : []),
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
  return <Menu anchor={{ x, y }} label={m.diagram.lineMenu({ name: lane.name })} title={lane.name} items={items} onClose={onClose} returnFocus={returnFocus} />;
}
