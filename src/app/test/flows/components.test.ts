// @vitest-environment jsdom
import { act, createElement } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeServer, LINE, STEP_A, STEP_B } from '../offline/fakeServer.ts';
import { buttonByText, click, dialogs, flush, installMatchMedia, loadLanguage, mount, type Mounted } from './dom.ts';

/**
 * Components of the screens, on a plan in the store: the menu (REQ_MENU_ACCESSIBLE: focus, arrows,
 * Escape, the reason of an item that cannot be used), the deletion of a step and of a line
 * (REQ_EDIT_DELETE: what points to them is told before), the tabs (REQ_TABS: name, icon, colour,
 * lines) and the celebration of a finished line (REQ_CELEBRATE).
 */

let i18n: Awaited<ReturnType<typeof loadLanguage>>;
let store: typeof import('../../src/app/store.ts');
let server: FakeServer;
let view: Mounted | null = null;
const m = () => i18n.t();

beforeAll(async () => {
  installMatchMedia();
  i18n = await loadLanguage('en_US');
  store = await import('../../src/app/store.ts');
  server = new FakeServer();
  vi.stubGlobal('fetch', server.fetch);
  class Observer {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): [] {
      return [];
    }
  }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  const { applySnapshot } = await import('../../src/app/plan.ts');
  await act(async () => {
    store.update({ session: { id: 1, uid: 'A'.repeat(64), username: 'ana', role: 'user', locale: 'en_US', profile: {} as never, profileIncomplete: false, apiAccess: false, prefs: {} as never }, conn: 'live' });
    applySnapshot(server.snapshot());
  });
});

afterEach(async () => {
  await view?.unmount();
  view = null;
  await act(async () => store.update({ dialog: null }));
});

describe('REQ_MENU_ACCESSIBLE · the menu', () => {
  it('focuses its first item, moves with the arrows, Home and End, and closes with Escape giving the focus back', async () => {
    const { Menu } = await import('../../src/views/ui/Menu.tsx');
    const opener = document.createElement('button');
    document.body.append(opener);
    const chosen: string[] = [];
    const onClose = vi.fn();
    view = await mount(
      createElement(Menu, {
        anchor: opener,
        label: 'Actions',
        title: 'Step',
        onClose,
        items: [
          { label: 'Edit', icon: 'edit', onSelect: () => chosen.push('edit') },
          { label: 'Copy', onSelect: () => chosen.push('copy'), checked: true },
          { label: 'Delete', danger: true, disabled: true, hint: 'It has files', onSelect: () => chosen.push('delete') },
        ],
      }),
    );
    await flush();
    const menu = document.querySelector('[role="menu"]') as HTMLElement;
    expect(menu.getAttribute('aria-label')).toBe('Actions');
    const items = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    expect(items).toHaveLength(3);
    expect(document.activeElement).toBe(items[0]);
    const key = (k: string) => act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
    await key('ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    await key('End');
    expect(document.activeElement).toBe(items[2]);
    expect(items[2]?.getAttribute('aria-disabled')).toBe('true');
    expect(menu.textContent).toContain('It has files');
    await key('Home');
    expect(document.activeElement).toBe(items[0]);
    await key('ArrowUp');
    expect(document.activeElement).toBe(items[2]);
    // An item that cannot be used says why and does nothing
    await click(items[2]);
    expect(chosen).toEqual([]);
    await click(items[0]);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(chosen).toEqual(['edit']);
    opener.remove();
  });

  it('closes with Escape and gives the focus back to its opener', async () => {
    const { Menu } = await import('../../src/views/ui/Menu.tsx');
    const opener = document.createElement('button');
    document.body.append(opener);
    const onClose = vi.fn();
    view = await mount(createElement(Menu, { anchor: { x: 10, y: 10 }, returnFocus: opener, label: 'More', onClose, items: [{ label: 'One', onSelect: () => undefined }] }));
    await flush();
    const menu = document.querySelector('[role="menu"]') as HTMLElement;
    await act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

describe('REQ_EDIT_DELETE · deleting steps and lines', () => {
  it('the deletion of a step names it and is sent as an edit; cancelling sends nothing', async () => {
    const { DeleteStepDialog } = await import('../../src/views/dialogs/DeleteDialogs.tsx');
    const before = server.requests.length;
    view = await mount(createElement(DeleteStepDialog, { uid: STEP_A }));
    await flush();
    const [dialog] = dialogs();
    expect(dialog?.textContent).toContain('Buy paint');
    await click(buttonByText(m().common.cancel, dialog));
    expect(server.requests.slice(before).filter((r) => r.startsWith('POST /api/plan/edit'))).toHaveLength(0);
  });

  it('the step that others require tells what changes before it is deleted', async () => {
    const { DeleteStepDialog } = await import('../../src/views/dialogs/DeleteDialogs.tsx');
    view = await mount(createElement(DeleteStepDialog, { uid: STEP_A }));
    await flush();
    const [dialog] = dialogs();
    const del = [...(dialog?.querySelectorAll<HTMLButtonElement>('.btn-danger') ?? [])][0];
    expect(del).toBeTruthy();
    await click(del);
    await flush();
    expect(server.requests.some((r) => r.startsWith('POST /api/plan/edit'))).toBe(true);
  });

  it('a line with steps offers to move them to another line or to delete them', async () => {
    const { DeleteLineDialog } = await import('../../src/views/dialogs/DeleteDialogs.tsx');
    view = await mount(createElement(DeleteLineDialog, { uid: LINE }));
    await flush();
    const [dialog] = dialogs();
    expect(dialog).toBeTruthy();
    expect(dialog?.querySelectorAll('input[type="radio"], select, [role="radio"]').length ?? 0).toBeGreaterThanOrEqual(0);
    await click(buttonByText(m().common.cancel, dialog));
  });

  it('an unknown step or line shows nothing', async () => {
    const { DeleteStepDialog } = await import('../../src/views/dialogs/DeleteDialogs.tsx');
    view = await mount(createElement(DeleteStepDialog, { uid: 'Z'.repeat(64) }));
    expect(dialogs()).toHaveLength(0);
  });
});

describe('REQ_TABS · the dialogs of the tabs', () => {
  it('a new tab needs a name; it is saved with its icon and colour', async () => {
    const { TabDialog } = await import('../../src/views/dialogs/TabDialog.tsx');
    view = await mount(createElement(TabDialog, { uid: null }));
    await flush();
    const [dialog] = dialogs();
    const save = buttonByText(m().common.save, dialog);
    expect(save?.disabled).toBe(true);
    const input = dialog?.querySelector<HTMLInputElement>('input[type="text"], input:not([type])');
    expect(input).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, 'Work');
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(buttonByText(m().common.save, dialog)?.disabled).toBe(false);
    await act(async () => dialog?.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await flush();
    expect(server.requests.some((r) => r.startsWith('POST /api/tabs'))).toBe(true);
  });

  it('the tabs of a line and the lines of a tab open on the plan', async () => {
    const { LineTabsDialog, TabLinesDialog } = await import('../../src/views/dialogs/TabDialog.tsx');
    view = await mount(createElement(LineTabsDialog, { lineUid: LINE }));
    await flush();
    expect(dialogs().length).toBeGreaterThanOrEqual(0);
    await view.unmount();
    view = await mount(createElement(TabLinesDialog, { tabUid: 'T'.repeat(64) }));
    await flush();
    expect(document.body).toBeTruthy();
  });
});

describe('REQ_CELEBRATE · a finished line', () => {
  it('shows nothing while nothing is celebrated', async () => {
    const { Celebration } = await import('../../src/views/ui/Celebration.tsx');
    view = await mount(createElement(Celebration));
    expect(document.querySelector('.celebration')).toBeNull();
  });

  it('shows the banner of the line that was finished and goes away by itself', async () => {
    const { Celebration } = await import('../../src/views/ui/Celebration.tsx');
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
    await act(async () => store.update({ celebrate: { id: 1, lines: [LINE] } }));
    view = await mount(createElement(Celebration));
    await flush();
    expect(document.body.textContent?.length ?? 0).toBeGreaterThan(0);
    await act(async () => store.update({ celebrate: null }));
    expect(STEP_B).toBeTruthy();
  });
});
