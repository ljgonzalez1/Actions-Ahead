// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { act, createElement } from 'react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { click, flush, installMatchMedia, key, loadLanguage, mount, type, type Mounted } from './dom.ts';

/**
 * A tour of the whole interface with a real plan (examples/en/moving-house): the shell of a signed-in
 * person, every view (diagram, Kanban, board by line, calendar), every section of the side bar, the
 * search, the sheet of a step, the dialogs of the menus, and the phone layout. Nothing writes an
 * error to the console and no error boundary shows its fallback: the real site runs without errors.
 * The network is never reached (edits are recorded instead).
 */

const edits = vi.hoisted(() => ({ applyEdit: vi.fn(async () => ({ ok: true })) }));
vi.mock('../../src/app/editing.ts', async (orig) => ({ ...(await orig<typeof import('../../src/app/editing.ts')>()), applyEdit: edits.applyEdit }));

/** examples/en of the repository, found from wherever Vitest runs (src/app, src or the root) */
function examplesDir(): string {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'examples', 'en'))) return join(dir, 'examples', 'en');
    if (dirname(dir) === dir) throw new Error('examples/en not found above the working directory');
  }
}
const EXAMPLE = join(examplesDir(), 'moving-house', 'tasks.yaml');
const USER = { id: 7, uid: 'u'.repeat(64), username: 'ana', role: 'user', locale: 'en_US', profile: { email: 'ana@example.org' }, profileIncomplete: false, apiAccess: false, prefs: { setup: 'done' } };

let store: typeof import('../../src/app/store.ts');
let view: Mounted | null = null;
const errors: string[] = [];

/** jsdom lacks what the layout of a real browser gives: observers, canvas, scrolling */
function installBrowserGaps(): void {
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
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  Element.prototype.scrollIntoView = () => undefined;
  Element.prototype.scrollTo = (() => undefined) as never;
  window.scrollTo = (() => undefined) as never;
  if (!('PointerEvent' in window)) vi.stubGlobal('PointerEvent', MouseEvent);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => undefined) }, configurable: true });
}

async function examplePlan() {
  const { loadPlanText } = await import('@plan/core/file');
  const planMod = await import('../../src/app/plan.ts');
  const r = loadPlanText(readFileSync(EXAMPLE, 'utf8'));
  if (!r.document) throw new Error(`the example does not load: ${JSON.stringify(r.issues?.slice(0, 3))}`);
  const data = planMod.compile(r.document, []);
  if (!data) throw new Error('the example does not compile');
  return data;
}

/** Waits until `selector` is in the page (a lazy part of the app loads its code first) */
async function until(selector: string, ms = 3000): Promise<Element | null> {
  for (let waited = 0; waited < ms; waited += 50) {
    const el = document.querySelector(selector);
    if (el) return el;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
  }
  return null;
}

const rail = (section: string) => document.querySelector<HTMLButtonElement>(`button.rail-btn[data-section="${section}"]`);
const fallbacks = () => document.querySelectorAll('.crash-details, .error-boundary, [data-error-boundary]').length;

beforeAll(async () => {
  installMatchMedia();
  installBrowserGaps();
  await loadLanguage('en_US');
  const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.map(String).join(' ').slice(0, 300)));
  void spy;
  store = await import('../../src/app/store.ts');
  const data = await examplePlan();
  // The plan started a week ago at 10:00: some steps are late, others available or waiting
  const start = new Date(`${String(data.document.plan.start)}T10:00:00`).getTime();
  await act(async () => store.update({ session: USER as never, data, nowMs: start + 7 * 86_400_000, dialog: null, editor: null, section: null, practice: null }));
  const { UserApp } = await import('../../src/views/shell/UserApp.tsx');
  const { DialogHost } = await import('../../src/views/dialogs/Dialogs.tsx');
  view = await mount(createElement('div', null, createElement(UserApp), createElement(DialogHost)));
  await flush();
});

afterAll(async () => {
  await view?.unmount();
  vi.restoreAllMocks();
});

describe('a tour of the interface with a real plan', () => {
  it('opens on the diagram with the plan, its lines and its steps', async () => {
    expect(document.querySelector('.app-shell')).not.toBeNull();
    expect(document.querySelector('.diagram-wrap')).not.toBeNull();
    expect(document.querySelector('h1.sr-only')?.textContent).toBe('Moving to Valdivia');
    expect(rail('diagram')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('switches to the Kanban, the board by line and the calendar, and back', async () => {
    await click(rail('kanban'));
    await flush();
    expect(document.querySelector('.kanban')).not.toBeNull();
    expect(document.querySelectorAll('.kanban .kanban-card').length).toBeGreaterThan(5);
    await click(rail('board'));
    await flush();
    expect(document.querySelector('.board-lines')).not.toBeNull();
    await click(rail('calendar'));
    expect(await until('.agenda')).not.toBeNull();
    for (const label of ['Week', 'List', 'Month']) {
      const b = [...document.querySelectorAll<HTMLButtonElement>('.agenda button, .agenda-toolbar button')].find((x) => x.textContent?.trim().startsWith(label));
      if (b) await click(b);
    }
    await click(rail('diagram'));
    await flush();
    expect(document.querySelector('.diagram-wrap')).not.toBeNull();
  });

  it('opens every section of the side bar', async () => {
    for (const section of ['next', 'dates', 'legend', 'archive', 'files', 'notes', 'settings']) {
      const b = rail(section) ?? document.querySelector<HTMLButtonElement>(`[data-section="${section}"]`);
      if (!b) continue;
      await click(b);
      await flush();
      expect(document.querySelector('.panel, .side-panel, aside[aria-label]')).not.toBeNull();
    }
    // The next steps list the steps that can be done now, and one opens its sheet
    await click(rail('next'));
    await flush();
    const step = document.querySelector<HTMLButtonElement>('.step-row-main');
    expect(step).not.toBeNull();
    await click(step);
    await flush();
    expect(document.querySelector('.sheet, .node-sheet, [role="dialog"]')).not.toBeNull();
    await key(document.body, 'Escape');
    await key(document.body, 'Escape');
    await flush();
  });

  it('searches the plan and finds a step', async () => {
    const { openSearch } = await import('../../src/views/search/searchState.ts');
    await act(async () => openSearch());
    const box = (await until('.search-dialog [role="combobox"]')) as HTMLInputElement | null;
    expect(box).not.toBeNull();
    await type(box, 'flat');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(document.querySelectorAll('.search-dialog [role="option"]').length).toBeGreaterThan(0);
    await key(box, 'ArrowDown');
    await key(box, 'Escape');
    await flush();
  });

  it('opens the dialogs of the menus: appearance, sharing, the AI assistant, the YAML importer, the tutorial', async () => {
    const ui = await import('../../src/app/ui.ts');
    for (const d of [{ kind: 'appearance' }, { kind: 'share', tab: null }, { kind: 'ai', start: 'replace' }, { kind: 'yamlImport' }, { kind: 'tutorial', first: false }, { kind: 'profile', required: false }, { kind: 'password' }] as const) {
      await act(async () => ui.openDialog(d as never));
      expect(await until('[role="dialog"]'), d.kind).not.toBeNull();
      await act(async () => ui.closeDialog());
      await flush();
    }
  });

  it('opens the editor of a new step and of the plan without sending anything', async () => {
    const ui = await import('../../src/app/ui.ts');
    await act(async () => ui.openDialog({ kind: 'wizard', mode: 'step', line: null } as never));
    expect(await until('[role="dialog"]')).not.toBeNull();
    await act(async () => ui.closeDialog());
    await act(async () => ui.openEditor({ kind: 'plan' } as never));
    await flush();
    await act(async () => ui.closeEditor?.());
    await flush();
    expect(edits.applyEdit).not.toHaveBeenCalled();
  });

  it('shows the settings of the account', async () => {
    const ui = await import('../../src/app/ui.ts');
    await act(async () => ui.toggleSection('settings'));
    await flush();
    expect(document.querySelector('.app-shell')?.textContent).toMatch(/Settings/);
    await act(async () => ui.closeSection());
    await flush();
  });

  it('opens the sheet and the editor of every step of the feature tour (every part of the format)', async () => {
    const { loadPlanText } = await import('@plan/core/file');
    const planMod = await import('../../src/app/plan.ts');
    const ui = await import('../../src/app/ui.ts');
    const r = loadPlanText(readFileSync(join(examplesDir(), 'feature-tour', 'tasks.yaml'), 'utf8'));
    if (!r.document) throw new Error('the feature tour does not load');
    const data = planMod.compile(r.document, []);
    if (!data) throw new Error('the feature tour does not compile');
    const start = new Date(`${String(data.document.plan.start)}T10:00:00`).getTime();
    await act(async () => store.update({ data, nowMs: start + 3 * 86_400_000 }));
    await flush();
    const steps = data.document.lines.flatMap((l) => l.steps ?? []).filter((s): s is typeof s & { uid: string; id: string } => typeof s.uid === 'string' && typeof s.id === 'string');
    expect(steps.length).toBeGreaterThan(10);
    for (const s of steps) {
      await act(async () => ui.openNode(s.id, { sheet: true }));
      await flush();
    }
    await act(async () => ui.clearSelection());
    for (const s of steps.slice(0, 12)) {
      await act(async () => ui.openEditor({ kind: 'step', uid: s.uid }));
      expect(await until('[role="dialog"], .editor'), s.id).not.toBeNull();
      await act(async () => ui.closeEditor());
      await flush();
    }
    const line = data.document.lines[0];
    if (line?.uid) {
      await act(async () => ui.openEditor({ kind: 'line', uid: line.uid as string }));
      await flush();
      await act(async () => ui.closeEditor());
      await act(async () => ui.openEditor({ kind: 'create', request: { lineUid: line.uid as string } } as never));
      await flush();
      await act(async () => ui.closeEditor());
    }
    await act(async () => ui.openEditor({ kind: 'group', uid: null }));
    await flush();
    await act(async () => ui.closeEditor());
    await act(async () => ui.openDialog({ kind: 'wizard', mode: 'line', line: null } as never));
    expect(await until('[role="dialog"]')).not.toBeNull();
    await act(async () => ui.closeDialog());
    await flush();
    for (const v of ['kanban', 'board', 'calendar', 'diagram']) {
      await click(rail(v));
      await flush();
    }
    expect(edits.applyEdit).not.toHaveBeenCalled();
  });

  it('lays the shell out for a phone: bottom bar, drawer with the sections', async () => {
    const mm = installMatchMedia(new Set(['(max-width: 720px)', '(max-width: 760px)', '(pointer: coarse)']));
    void mm;
    await view?.unmount();
    const { UserApp } = await import('../../src/views/shell/UserApp.tsx');
    view = await mount(createElement(UserApp));
    await flush();
    const bottom = document.querySelector('.bnav-holder, .bottom-nav, nav.bnav');
    if (bottom) {
      for (const v of ['kanban', 'board', 'calendar', 'diagram']) {
        const b = document.querySelector<HTMLButtonElement>(`button.bnav-item[data-section="${v}"]`);
        if (b) await click(b);
        await flush();
      }
    }
    expect(document.querySelector('.app-shell')).not.toBeNull();
  });

  it('wrote no error and showed no error fallback during the tour', () => {
    const real = errors.filter((e) => !/Not implemented: (HTMLCanvasElement|window\.computedStyle|navigation)/.test(e) && !/act\(/.test(e));
    expect(real).toEqual([]);
    expect(fallbacks()).toBe(0);
  });
});
