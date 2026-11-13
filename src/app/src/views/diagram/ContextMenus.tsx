import { LANE_ORDERS, type LaneOrder } from '@plan/config';
import type { CompiledPlan, Evaluation, PlanEdge } from '@plan/core';
import type { InsertEdge } from '@plan/core/edit';
import { navigateToKey } from '../../app/navigate.ts';
import { openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { toggleHighlight, useHighlight } from './highlight.ts';
import { nodeActions } from './nodeActions.ts';

/**
 * REQ_MENU_NODE, REQ_MENU_LINE (LaneMenu.tsx), REQ_MENU_BACKGROUND, REQ_INSERT_NODE, REQ_ORDER_CRITERIA:
 * the menus of the diagram. Each one is the same whatever opened it — right click, Shift+F10 or the
 * Menu key, the visible options button, a long press — and acts on the thing under the pointer (its
 * uid), even when another one is selected. They open inside the visible part of the screen.
 */

export type DiagramMenuState =
  /** By uid: the menu acts on that step even when its key changes before an action is chosen */
  | { kind: 'node'; uid: string; x: number; y: number; returnFocus?: HTMLElement | null }
  /** By its ends (keys, option, kind): an edge index changes with any new revision */
  | { kind: 'edge'; edge: InsertEdge; x: number; y: number; returnFocus?: HTMLElement | null }
  | { kind: 'lane'; uid: string; x: number; y: number; after: string | null; returnFocus?: HTMLElement | null }
  | { kind: 'background'; x: number; y: number; lane: string | null; after: string | null; returnFocus?: HTMLElement | null }
  | { kind: 'order'; x: number; y: number; anchor?: HTMLElement | null; returnFocus?: HTMLElement | null };

export function NodeMenu({ plan, ev, uid, x, y, readOnly, returnFocus, onClose }: { plan: CompiledPlan; ev: Evaluation; uid: string; x: number; y: number; readOnly: boolean; returnFocus?: HTMLElement | null; onClose: () => void }) {
  const { m } = useI18n();
  const lit = useHighlight();
  const id = plan.uidToId[uid] ?? '';
  const node = plan.nodes[id];
  // Deleted meanwhile (another device): nothing to act on
  if (!node) return null;
  const items: MenuItem[] = nodeActions({ plan, ev, id, readOnly, highlight: { active: lit === uid, toggle: () => toggleHighlight(uid) } }).map((a) => ({
    icon: a.icon,
    label: a.label,
    onSelect: a.run,
    disabled: a.disabled,
    hint: a.hint,
    danger: a.danger,
    divider: a.divider,
  }));
  return <Menu anchor={{ x, y }} label={m.areas.diagram.node.menu({ title: node.title })} title={node.title} items={items} onClose={onClose} returnFocus={returnFocus} />;
}

export function EdgeMenu({
  plan,
  edge,
  x,
  y,
  readOnly,
  onInsert,
  returnFocus,
  onClose,
}: {
  plan: CompiledPlan;
  edge: InsertEdge;
  x: number;
  y: number;
  readOnly: boolean;
  onInsert: (edge: InsertEdge) => void;
  returnFocus?: HTMLElement | null;
  onClose: () => void;
}) {
  const { m } = useI18n();
  const d = m.areas.diagram.edge;
  // The same connection in the plan as it is now (null when it changed meanwhile)
  const e = findEdge(plan, edge);
  const from = e ? plan.nodes[e.from] : undefined;
  const to = e ? plan.nodes[e.to] : undefined;
  if (!e || !to) return null;
  const fromName = e.implicit ? m.diagram.start : (from?.title ?? e.from);
  const insertable = e.kind !== 'link' && !e.back;
  const items: MenuItem[] = [];
  if (!readOnly) items.push({ icon: 'addCircle', label: d.insert, onSelect: () => onInsert(edgeRef(e)), disabled: !insertable, hint: insertable ? d.insertHint : d.notInsertable });
  if (!e.implicit && from) items.push({ icon: 'arrowUp', label: d.goFrom({ step: from.title }), onSelect: () => void navigateToKey(e.from, { sheet: true }), divider: !readOnly });
  items.push({ icon: 'arrowDown', label: d.goTo({ step: to.title }), onSelect: () => void navigateToKey(e.to, { sheet: true }), divider: !readOnly && e.implicit });
  return <Menu anchor={{ x, y }} label={d.menu({ from: fromName, to: to.title })} title={`${fromName} → ${to.title}${e.option ? ` (${e.option})` : ''}`} items={items} onClose={onClose} returnFocus={returnFocus} />;
}

/** What identifies a connection across revisions (its index does not) */
export const edgeRef = (e: PlanEdge): InsertEdge => ({ from: e.from, to: e.to, kind: e.kind, option: e.option, back: e.back, implicit: e.implicit });

export function findEdge(plan: CompiledPlan, r: InsertEdge): PlanEdge | null {
  return plan.edges.find((e) => e.from === r.from && e.to === r.to && e.kind === r.kind && (e.option ?? null) === (r.option ?? null) && e.back === !!r.back) ?? null;
}

export function BackgroundMenu({
  plan,
  x,
  y,
  lane,
  readOnly,
  onCreate,
  onFit,
  onOrder,
  returnFocus,
  onClose,
}: {
  plan: CompiledPlan;
  x: number;
  y: number;
  lane: string | null;
  readOnly: boolean;
  onCreate: () => void;
  onFit: () => void;
  onOrder: () => void;
  returnFocus?: HTMLElement | null;
  onClose: () => void;
}) {
  const { m } = useI18n();
  const d = m.areas.diagram.background;
  const laneName = lane ? plan.lanes.find((l) => l.id === lane)?.name : undefined;
  const hasLines = plan.lanes.some((l) => !l.synthetic && !l.archived);
  const items: MenuItem[] = [];
  if (!readOnly) {
    items.push({ icon: 'addCircle', label: laneName ? d.createIn({ line: laneName }) : d.create, onSelect: onCreate, disabled: !hasLines, hint: hasLines ? (laneName ? undefined : d.createAsk) : d.noLines });
    items.push({ icon: 'wand', label: m.diagram.createLine, onSelect: () => openDialog({ kind: 'wizard', mode: 'line', line: null }) });
  }
  items.push({ icon: 'fitScreen', label: m.topbar.fit, onSelect: onFit, divider: !readOnly });
  items.push({ icon: 'sort', label: d.order, onSelect: onOrder });
  return <Menu anchor={{ x, y }} label={d.menu} items={items} onClose={onClose} returnFocus={returnFocus} />;
}

/** REQ_ORDER_CRITERIA: the order of the lines of this device, the active one marked, and back to the plan's */
export function OrderMenu({
  anchor,
  current,
  onChoose,
  onRestore,
  returnFocus,
  onClose,
}: {
  anchor: { x: number; y: number } | HTMLElement;
  current: LaneOrder;
  onChoose: (c: LaneOrder) => void;
  onRestore: () => void;
  returnFocus?: HTMLElement | null;
  onClose: () => void;
}) {
  const { m } = useI18n();
  const o = m.areas.diagram.order;
  const items: MenuItem[] = LANE_ORDERS.map((c) => ({ icon: 'sort', label: o.criteria[c], checked: current === c, hint: c === 'manual' ? o.manualHint : undefined, onSelect: () => onChoose(c) }));
  items.push({ icon: 'refresh', label: o.restore, onSelect: onRestore, divider: true, disabled: current === 'plan', hint: current === 'plan' ? o.alreadyPlan : undefined });
  return <Menu anchor={anchor} label={o.title} title={o.active({ criterion: o.criteria[current] })} items={items} onClose={onClose} returnFocus={returnFocus} />;
}
