import type { CompiledPlan, TabInfo } from '@plan/core';
import { useEffect, useRef, useSyncExternalStore, type KeyboardEvent } from 'react';
import { openTab } from '../../app/account.ts';
import { getState, store, useStore } from '../../app/store.ts';
import { useI18n } from '../../i18n/index.ts';
import { Icon } from '../ui/Icon.tsx';
import { Modal } from '../ui/Modal.tsx';
import { FreshLoginWatcher } from './freshLogin.ts';

/**
 * AP2_TABS_INICIO: after a NEW sign-in (not a reload, not opening the cached copy offline) a separate
 * screen asks which tab to open: the implicit view of the whole plan and every tab the account can
 * see. Nothing opens until a choice is made; the chooser is not a tab and never shows in the tab bar.
 * The choice is the device's preference (`tab`), so a reload or an offline start afterwards restores
 * it without asking again. Without tabs there is nothing to choose: the whole plan opens, no chooser.
 */

const watcher = new FreshLoginWatcher();
const listeners = new Set<() => void>();
let version = 0;
const notify = () => {
  version++;
  for (const l of listeners) l();
};

/*
 * The watcher must see the session from the very start of the page (before the boot decides it), so
 * it is installed when this module loads: the shell imports it statically, App imports the shell.
 */
watcher.observe(getState().session);
store.subscribe(() => {
  const before = watcher.waiting;
  watcher.observe(getState().session);
  if (watcher.waiting !== before) notify();
});

function useChooserWaiting(): boolean {
  useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => version,
    () => version,
  );
  return watcher.waiting;
}

/** The lines a tab shows, for the chooser's hint */
function linesOf(tab: TabInfo, plan: CompiledPlan, lineTabs: Readonly<Record<string, readonly string[]>>): number {
  return plan.lanes.filter((l) => !l.synthetic && !l.archived && (lineTabs[l.uid] ?? []).includes(tab.uid)).length;
}

export function TabChooser({ plan }: { plan: CompiledPlan }) {
  const { m } = useI18n();
  const c = m.areas.views.chooser;
  const waiting = useChooserWaiting();
  const tabs = useStore((s) => s.tabs);
  const lineTabs = useStore((s) => s.lineTabs);
  // The first steps of a new account (language, sizes, tutorial) go first
  const busy = useStore((s) => s.dialog !== null || s.editor !== null);
  const listRef = useRef<HTMLUListElement>(null);
  const show = waiting && tabs.length > 0 && !busy;

  // Nothing to choose: the whole plan, and the chooser is done for this sign-in
  useEffect(() => {
    if (waiting && tabs.length === 0 && !busy) {
      watcher.done();
      notify();
    }
  }, [waiting, tabs.length, busy]);
  useEffect(() => {
    if (show) listRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [show]);
  if (!show) return null;

  const choose = (tab: string | null) => {
    watcher.done();
    notify();
    openTab(tab);
  };
  const onKey = (e: KeyboardEvent<HTMLUListElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const items = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.min(items.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
    e.preventDefault();
    items[next]?.focus();
  };
  const all = plan.lanes.filter((l) => !l.synthetic && !l.archived).length;
  // A dialog that waits for the choice: no close button, Escape and the backdrop do nothing (locked)
  return (
    <Modal title={c.title} icon="layers" onClose={() => undefined} locked size="md" className="tab-chooser">
      <p className="muted">{c.hint}</p>
      <ul ref={listRef} className="tab-chooser-list" onKeyDown={onKey}>
        <li>
          <button type="button" className="tab-chooser-item is-main" onClick={() => choose(null)}>
            <Icon name="sitemap" />
            <span className="tab-chooser-text">
              <span className="tab-chooser-name">{c.whole}</span>
              <span className="tab-chooser-sub">{c.lines({ n: all })}</span>
            </span>
          </button>
        </li>
        {tabs.map((t) => (
          <li key={t.uid}>
            <button type="button" className="tab-chooser-item" onClick={() => choose(t.uid)}>
              <Icon name="folder" />
              <span className="tab-chooser-text">
                <span className="tab-chooser-name">{t.name}</span>
                <span className="tab-chooser-sub">{c.lines({ n: linesOf(t, plan, lineTabs) })}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/** Tests and the shell: whether a new sign-in waits for its chooser */
export const chooserWaiting = (): boolean => watcher.waiting;
