import type { TabInfo } from '@plan/core';
import { useRef, useState } from 'react';
import { openTab } from '../../app/account.ts';
import { deleteTab, orderTabs } from '../../app/edits.ts';
import { getState, useStore } from '../../app/store.ts';
import { confirmAction, openDialog } from '../../app/ui.ts';
import { useI18n } from '../../i18n/index.ts';
import { isIconName } from '../../lib/icons.ts';
import { usePlan } from '../../app/plan.ts';
import { Icon } from '../ui/Icon.tsx';
import { Menu } from '../ui/Menu.tsx';
import { ScrollRow } from '../ui/ScrollRow.tsx';

/** A long press opens the menu of a tab on touch screens */
const LONG_PRESS_MS = 520;

/**
 * Tabs: the main one (always first, with every line) and the person's own tabs, which group some
 * lines by topic. Tap to open; long press or right click for the menu (rename, icon, order,
 * delete). Arrows move between tabs.
 */
export function TabBar() {
  const { m } = useI18n();
  const tabs = useStore((s) => s.tabs);
  const current = useStore((s) => s.prefs.tab);
  const lineTabs = useStore((s) => s.lineTabs);
  const plan = usePlan();
  const [menu, setMenu] = useState<{ tab: TabInfo; anchor: HTMLElement } | null>(null);
  const press = useRef<number | null>(null);
  // Lines of each tab: in use and archived (APP_ARCHIVADAS_CONTEO: «Home 4 (3+1)»)
  const archivedLines = new Set((plan?.lanes ?? []).filter((l) => !l.synthetic && l.archived).map((l) => l.uid));
  const counts = new Map<string, { active: number; archived: number }>();
  for (const [line, list] of Object.entries(lineTabs))
    for (const uid of list) {
      const c = counts.get(uid) ?? { active: 0, archived: 0 };
      if (archivedLines.has(line)) c.archived++;
      else c.active++;
      counts.set(uid, c);
    }
  const countText = (uid: string): string => {
    const c = counts.get(uid) ?? { active: 0, archived: 0 };
    return c.archived ? m.tabs.countArchived({ n: c.active + c.archived, active: c.active, archived: c.archived }) : m.common.count({ n: c.active });
  };
  const countTitle = (uid: string): string => {
    const c = counts.get(uid) ?? { active: 0, archived: 0 };
    return c.archived ? m.tabs.linesArchived({ n: c.active, archived: c.archived }) : m.tabs.lines({ n: c.active });
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const ids: Array<string | null> = [null, ...tabs.map((t) => t.uid)];
    const i = ids.indexOf(current);
    const next = ids[(i + (e.key === 'ArrowRight' ? 1 : -1) + ids.length) % ids.length] ?? null;
    openTab(next);
    requestAnimationFrame(() => document.getElementById(`tab-${next ?? 'main'}`)?.focus());
  };

  const move = (tab: TabInfo, delta: number) => {
    const order = getState().tabs.map((t) => t.uid);
    const i = order.indexOf(tab.uid);
    const j = i + delta;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j] as string, order[i] as string];
    void orderTabs(order);
  };

  const startPress = (tab: TabInfo, el: HTMLElement) => {
    press.current = window.setTimeout(() => setMenu({ tab, anchor: el }), LONG_PRESS_MS);
  };
  const endPress = () => {
    if (press.current !== null) clearTimeout(press.current);
    press.current = null;
  };

  return (
    <ScrollRow outerClassName="tabbar-row" className="tabbar" role="tablist" aria-label={m.tabs.title} onKeyDown={onKey} elastic>
      <button id="tab-main" type="button" role="tab" aria-selected={current === null} tabIndex={current === null ? 0 : -1} className="tab-chip tab-main" onClick={() => openTab(null)} title={m.tabs.mainHint}>
        <Icon name="layers" />
        <span>{m.tabs.main}</span>
      </button>
      {tabs.map((tab) => (
        <button
          key={tab.uid}
          id={`tab-${tab.uid}`}
          type="button"
          role="tab"
          aria-selected={current === tab.uid}
          tabIndex={current === tab.uid ? 0 : -1}
          className="tab-chip"
          data-color={tab.color ?? undefined}
          onClick={() => openTab(tab.uid)}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenu({ tab, anchor: e.currentTarget });
          }}
          onPointerDown={(e) => e.pointerType !== 'mouse' && startPress(tab, e.currentTarget)}
          onPointerUp={endPress}
          onPointerLeave={endPress}
          onPointerCancel={endPress}
          title={countTitle(tab.uid)}
          aria-label={`${tab.name}: ${countTitle(tab.uid)}`}
        >
          <Icon name={isIconName(tab.icon) ? tab.icon : 'folder'} />
          <span>{tab.name}</span>
          <span className="tab-count" aria-hidden="true">
            {countText(tab.uid)}
          </span>
        </button>
      ))}
      {current && tabs.some((t) => t.uid === current) && (
        <button type="button" className="tab-chip tab-lines" onClick={() => openDialog({ kind: 'tabLines', tabUid: current })} aria-label={m.tabs.addLines} title={m.tabs.addLines}>
          <Icon name="addLink" />
          <span className="hide-phone">{m.tabs.linesButton}</span>
        </button>
      )}
      <button type="button" className="tab-chip tab-add" onClick={() => openDialog({ kind: 'tab', uid: null })} aria-label={m.tabs.add} title={m.tabs.add}>
        <Icon name="add" />
      </button>
      {menu && (
        <Menu
          anchor={menu.anchor}
          label={menu.tab.name}
          onClose={() => setMenu(null)}
          items={[
            { icon: 'addLink', label: m.tabs.addLines, onSelect: () => openDialog({ kind: 'tabLines', tabUid: menu.tab.uid }) },
            { icon: 'edit', label: m.tabs.edit, onSelect: () => openDialog({ kind: 'tab', uid: menu.tab.uid }) },
            { icon: 'share', label: m.shareDialog.thisTab, onSelect: () => openDialog({ kind: 'share', tab: menu.tab.uid }) },
            { icon: 'chevronLeft', label: m.editor.moveLeft, onSelect: () => move(menu.tab, -1), disabled: tabs[0]?.uid === menu.tab.uid },
            { icon: 'chevronRight', label: m.editor.moveRight, onSelect: () => move(menu.tab, 1), disabled: tabs[tabs.length - 1]?.uid === menu.tab.uid },
            {
              icon: 'del',
              label: m.tabs.delete,
              danger: true,
              divider: true,
              onSelect: () =>
                confirmAction({
                  title: m.tabs.deleteTitle({ name: menu.tab.name }),
                  message: m.tabs.deleteHint,
                  confirm: m.common.delete,
                  danger: true,
                  onConfirm: () => deleteTab(menu.tab.uid),
                }),
            },
          ]}
        />
      )}
    </ScrollRow>
  );
}
