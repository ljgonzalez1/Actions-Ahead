import { localeSync } from '@plan/i18n/all';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * AP2_NAVEGAR_AL_CREAR (and AP2_GRAFO_VECINOS, AP2_CALENDARIO_NODO): the navigation controller by
 * uid opens the tab that shows the step's line, expands its collapsed line and its groups, shows the
 * diagram, opens the step (centred, focused) and keeps a way back; a missing, archived or not shared
 * step is explained instead of a blank screen.
 */

vi.mock('../src/i18n/index.ts', () => ({ t: () => localeSync('en_US').m }));

let nav: typeof import('../src/app/navigate.ts');
let store: typeof import('../src/app/store.ts');
let planMod: typeof import('../src/app/plan.ts');

const TEXT = `format: 0.8.3
plan:
  title: Prueba
  start: "2026-11-04"
lines:
  - id: CASA
    name: Casa
    steps:
      - { id: PINTAR, title: Pintar }
  - id: BANCO
    name: Banco
    steps:
      - { id: CREDITO, title: Pedir crédito }
  - id: VIEJA
    name: Vieja
    archived: true
    steps:
      - { id: OLVIDO, title: Olvidado }
`;

const TAB = 't'.repeat(64);
let calls: string[];
const later: Array<() => void> = [];

beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  g['window'] = globalThis;
  g['matchMedia'] = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  g['document'] ??= { documentElement: {}, cookie: '', addEventListener: () => undefined, visibilityState: 'visible' };
  store = await import('../src/app/store.ts');
  planMod = await import('../src/app/plan.ts');
  nav = await import('../src/app/navigate.ts');
  const { loadPlanText } = await import('@plan/core/file');
  const r = loadPlanText(TEXT);
  if (!r.document) throw new Error('fixture');
  store.update({ data: planMod.compile(r.document, []) });
});

const uidOf = (id: string) => store.getState().data!.plan.nodes[id]!.uid;
const laneUid = (id: string) => store.getState().data!.plan.lanes.find((l) => l.id === id)!.uid;

beforeEach(() => {
  calls = [];
  later.length = 0;
  nav.clearNavigationHistory();
  store.update({
    prefs: { ...store.getState().prefs, tab: TAB },
    tabs: [{ uid: TAB, name: 'Hogar' } as never],
    lineTabs: { [laneUid('CASA')]: [TAB] },
    lines: {},
    device: { sidebarOpen: true, view: 'calendar' },
    selected: null,
    sheetOpen: false,
    section: null,
    share: null,
  });
  nav.setNavigateEffects({
    openTab: (tab) => {
      calls.push(`tab:${tab ?? 'main'}`);
      store.update((s) => ({ prefs: { ...s.prefs, tab } }));
    },
    expandLine: (uid) => void calls.push(`expand:${uid === laneUid('BANCO') ? 'BANCO' : uid}`),
    setView: (v) => {
      calls.push(`view:${v}`);
      store.update((s) => ({ device: { ...s.device, view: v } }));
    },
    openNode: (id, o) => {
      calls.push(`open:${id}:${o.sheet}:${o.zoom}`);
      store.update({ selected: id, sheetOpen: o.sheet });
    },
    openArchive: () => void calls.push('archive'),
    notify: (msg) => void calls.push(`notify:${msg}`),
    later: (fn) => void later.push(fn),
  });
});

describe('AP2_NAVEGAR_AL_CREAR · navigation by uid', () => {
  it('a step of the open tab: shows the diagram, then opens it (after the view mounts)', () => {
    const r = nav.navigateToUid(uidOf('PINTAR'));
    expect(r).toMatchObject({ ok: true, id: 'PINTAR', tab: TAB });
    expect(calls).toEqual(['view:diagram']);
    later.forEach((f) => f());
    expect(calls).toEqual(['view:diagram', 'open:PINTAR:true:true']);
    expect(nav.takeFocusRequest('PINTAR')).toBe(true);
    expect(nav.takeFocusRequest('PINTAR')).toBe(false);
  });

  it('a step of another tab with its line collapsed: opens the tab that shows it, expands the line', () => {
    store.update({ lines: { [laneUid('BANCO')]: { collapsed: true, updatedAt: null, version: 1 } }, device: { sidebarOpen: true, view: 'diagram' } });
    const r = nav.navigateToUid(uidOf('CREDITO'), { sheet: false });
    // BANCO is in no tab: the main one shows it
    expect(r).toMatchObject({ ok: true, tab: null, expanded: [laneUid('BANCO')] });
    expect(calls).toEqual(['tab:main', 'expand:BANCO']);
    later.forEach((f) => f());
    expect(calls.at(-1)).toBe('open:CREDITO:false:true');
  });

  it('groups (sub-boxes) are opened by the registered expanders', () => {
    const off = nav.registerAncestorExpander((uid) => (uid === uidOf('PINTAR') ? ['group-1'] : []));
    store.update({ device: { sidebarOpen: true, view: 'diagram' } });
    const r = nav.navigateToUid(uidOf('PINTAR'));
    expect(r).toMatchObject({ ok: true, expanded: ['group-1'] });
    off();
  });

  it('keeps a way back: tab, view, selection and section as they were', () => {
    store.update({ selected: 'PINTAR', sheetOpen: true, section: 'next', device: { sidebarOpen: true, view: 'calendar' } });
    nav.navigateToUid(uidOf('CREDITO'));
    later.forEach((f) => f());
    expect(store.getState().prefs.tab).toBeNull();
    expect(nav.navigateBack()).toBe(true);
    expect(store.getState()).toMatchObject({ selected: 'PINTAR', sheetOpen: true, section: 'next', device: { view: 'calendar' }, prefs: { tab: TAB } });
    expect(nav.navigateBack()).toBe(false);
  });

  it('a step that is gone, archived or outside a shared link is explained, never a blank screen', () => {
    expect(nav.navigateToUid('z'.repeat(64))).toEqual({ ok: false, reason: 'missing' });
    expect(calls).toEqual([`notify:${localeSync('en_US').m.areas.diagram.navigate.missing}`]);
    calls.length = 0;
    expect(nav.navigateToUid(uidOf('OLVIDO'))).toEqual({ ok: false, reason: 'archived' });
    expect(calls[0]).toBe('archive');
    store.update({ share: { hiddenLine: 'BANCO' } as never });
    expect(nav.navigateToUid(uidOf('CREDITO'))).toEqual({ ok: false, reason: 'not-shared' });
    expect(nav.navigateToKey('NOPE')).toEqual({ ok: false, reason: 'missing' });
    expect(nav.useNavigationBack).toBeTypeOf('function');
  });

  it('locates without changing anything', () => {
    const before = JSON.stringify(store.getState().prefs);
    expect(nav.locateStep(store.getState(), uidOf('CREDITO'))).toMatchObject({ ok: true, tab: null });
    expect(JSON.stringify(store.getState().prefs)).toBe(before);
    expect(nav.tabShowingLine(laneUid('CASA'), [{ uid: TAB } as never], { [laneUid('CASA')]: [TAB] })).toBe(TAB);
  });
});
