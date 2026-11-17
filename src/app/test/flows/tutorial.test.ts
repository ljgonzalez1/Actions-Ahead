// @vitest-environment jsdom
import { FORMAT_VERSION } from '@plan/config';
import { act, createElement } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRACTICE_STAGES } from '../../src/lib/practiceModel.ts';
import { buttonByText, click, flush, installMatchMedia, key, loadLanguage, mount, type Mounted } from './dom.ts';

/**
 * REQ_TUTORIAL: the tour (with the step about AI assistants that hand back files, and what to do when
 * one answers with text) ends offering the optional practice; the practice follows the plan, says
 * what to do next with the names to copy, steps aside while a window is open (the window says it
 * instead), can be left, comes back after a reload, and at the end keeps or removes its two lines.
 */

const edits = vi.hoisted(() => ({ applyEdit: vi.fn(async () => ({ ok: true })) }));
vi.mock('../../src/app/editing.ts', async (orig) => ({ ...(await orig<typeof import('../../src/app/editing.ts')>()), applyEdit: edits.applyEdit }));

let i18n: Awaited<ReturnType<typeof loadLanguage>>;
let store: typeof import('../../src/app/store.ts');
let planMod: typeof import('../../src/app/plan.ts');
let practice: typeof import('../../src/app/practice.ts');
let view: Mounted | null = null;

const USER = { id: 7, uid: 'u'.repeat(64), username: 'ana', role: 'user', locale: 'en_US', profile: { email: 'ana@example.org' }, profileIncomplete: false, apiAccess: false, prefs: {} };

const OLD = `  - uid: "${'o'.repeat(64)}"\n    id: OLD\n    name: Old line\n    steps:\n      - { id: OLD_A, title: Something else }\n`;
const DINNER_START = `  - uid: "${'d'.repeat(64)}"\n    id: DIN\n    name: Dinner\n    steps:\n      - { id: MENU, title: Choose the menu }\n`;
const FULL = `${OLD}  - uid: "${'d'.repeat(64)}"
    id: DIN
    name: Dinner
    steps:
      - { id: MENU, title: Choose the menu }
      - { id: BUY, title: Buy the groceries, requires: [MENU, INVITE] }
      - { id: COOK, title: Cook the dinner, requires: BUY, not_before: "BUY.done + 1 h", deadline: "BUY.done + 5 h" }
      - { id: SERVE, title: Serve the dinner, requires: COOK }
  - uid: "${'g'.repeat(64)}"
    id: GUE
    name: Guests
    steps:
      - { id: LIST, title: Make the guest list }
      - { id: INVITE, title: Send the invitations, requires: LIST }
      - { id: CONFIRM, title: Confirm who is coming, requires: INVITE, deadline: "start + 6 d" }
`;

async function plan(lines: string) {
  const { loadPlanText } = await import('@plan/core/file');
  const r = loadPlanText(`format: ${FORMAT_VERSION}\nplan:\n  uid: "${'p'.repeat(64)}"\n  title: Home\n  start: 2026-11-13\nlines:\n${lines}`);
  if (!r.document) throw new Error('fixture');
  return planMod.compile(r.document, []);
}

/** A new version of the plan (the lines keep their uids from one version to the next, as on the server) */
async function setPlan(lines: string) {
  const data = await plan(lines);
  await act(async () => store.update({ data, nowMs: new Date(2026, 10, 13, 10, 0).getTime() }));
}

beforeAll(async () => {
  installMatchMedia();
  i18n = await loadLanguage('en_US');
  store = await import('../../src/app/store.ts');
  planMod = await import('../../src/app/plan.ts');
  practice = await import('../../src/app/practice.ts');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => undefined) }, configurable: true });
});

beforeEach(async () => {
  localStorage.clear();
  edits.applyEdit.mockClear();
  await act(async () => store.update({ session: USER as never, practice: null, dialog: null, editor: null, sheetOpen: false, snack: null }));
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

const coach = () => document.querySelector('.practice');

describe('the tour', () => {
  it('explains AI assistants that hand back files (and plain text saved as .yaml), and ends offering the optional practice', async () => {
    await setPlan('');
    const { default: Tutorial } = await import('../../src/views/tutorial/Tutorial.tsx');
    view = await mount(createElement(Tutorial, { first: false }));
    const t = i18n.t().tutorial;
    const card = () => document.querySelector('.tour-card');
    expect(card()?.textContent).toContain(t.steps.welcome.title);
    await key(document.body, 'ArrowRight');
    await key(document.body, 'ArrowRight');
    expect(card()?.querySelector('h2')?.textContent).toBe(t.steps.ai.title);
    const points = [...(card()?.querySelectorAll('.tour-points li') ?? [])].map((li) => li.textContent ?? '');
    expect(points).toHaveLength(3);
    expect(points[0]).toMatch(/Claude.*ChatGPT.*Gemini/);
    expect(points[1]).toContain('plan.yaml');
    expect(points.join(' ')).toContain('.yml');
    // .txt is accepted without being said
    expect(card()?.textContent).not.toContain('.txt');
    for (let i = 0; i < 20; i++) await key(document.body, 'ArrowRight');
    expect(card()?.querySelector('h2')?.textContent).toBe(t.steps.practice.title);
    expect(buttonByText(t.notNow)).not.toBeNull();
    // The plan is empty: the first line can also be made with the wizard
    expect(buttonByText(t.firstLine)).not.toBeNull();
    await act(async () => store.update({ dialog: { kind: 'tutorial', first: false } }));
    await click(buttonByText(t.practiceStart));
    expect(store.getState().dialog).toBeNull();
    expect(store.getState().practice).toMatchObject({ baseline: [], collapsed: false });
  });
});

describe('the practice', () => {
  it('starts after the lines already in the plan, shows what to do with the names to copy, and follows the plan', async () => {
    await setPlan(OLD);
    practice.startPractice();
    const oldUid = store.getState().data!.plan.lanes.find((l) => l.id === 'OLD')!.uid;
    expect(store.getState().practice?.baseline).toEqual([oldUid]);
    const { default: Practice } = await import('../../src/views/tutorial/Practice.tsx');
    view = await mount(createElement(Practice));
    const x = i18n.t().areas.practice;
    expect(coach()?.textContent).toContain(x.stages.line1.title);
    expect(coach()?.textContent).toContain(x.of({ n: 1, total: PRACTICE_STAGES.length }));
    expect(coach()?.textContent).toContain(x.names.line1);
    expect(coach()?.textContent).toContain(x.descriptions.line1);
    await click(document.querySelector(`[aria-label="${x.copy({ text: x.names.line1 })}"]`));
    await flush();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(x.names.line1);
    // The line and its first step: on to B, with a short glow
    await setPlan(`${OLD}${DINNER_START}`);
    expect(coach()?.textContent).toContain(x.stages.b.title);
    expect(coach()?.classList.contains('is-flash')).toBe(true);
    expect(coach()?.textContent).toContain(x.of({ n: 3, total: PRACTICE_STAGES.length }));
    // Folded: one line with what to do now, kept on this device
    await click(buttonByText(x.collapse));
    expect(coach()?.querySelector('.practice-body')).toBeNull();
    expect(coach()?.querySelector('.practice-peek')?.textContent).toBe(x.stages.b.title);
    expect(JSON.parse(localStorage.getItem('ap:practice:7') ?? '{}')).toMatchObject({ collapsed: true });
  });

  it('steps aside while a window is open, and the window shows the same instruction', async () => {
    await setPlan(OLD);
    practice.startPractice();
    const { default: Practice, PracticeHint } = await import('../../src/views/tutorial/Practice.tsx');
    view = await mount(createElement('div', null, createElement(Practice), createElement('div', { className: 'in-dialog' }, createElement(PracticeHint))));
    expect(coach()).not.toBeNull();
    await act(async () => store.update({ dialog: { kind: 'wizard', mode: 'line', line: null } as never }));
    expect(coach()).toBeNull();
    const x = i18n.t().areas.practice;
    expect(document.querySelector('.in-dialog .practice-hint')?.textContent).toContain(x.stages.line1.body);
  });

  it('can be left (asked first); what was created stays', async () => {
    await setPlan(OLD);
    practice.startPractice();
    const { default: Practice } = await import('../../src/views/tutorial/Practice.tsx');
    view = await mount(createElement(Practice));
    const x = i18n.t().areas.practice;
    await click(document.querySelector(`.practice [aria-label="${x.leave}"]`));
    const dialog = store.getState().dialog;
    expect(dialog?.kind).toBe('confirm');
    if (dialog?.kind !== 'confirm') throw new Error('no confirmation');
    expect(dialog.message).toBe(x.leaveBody);
    await act(async () => void (await dialog.onConfirm()));
    expect(store.getState().practice).toBeNull();
    expect(localStorage.getItem('ap:practice:7')).toBeNull();
    expect(edits.applyEdit).not.toHaveBeenCalled();
  });

  it('comes back after a reload of the page', async () => {
    await setPlan(OLD);
    localStorage.setItem('ap:practice:7', JSON.stringify({ startedAt: Date.now(), baseline: [], collapsed: false }));
    const { default: Practice } = await import('../../src/views/tutorial/Practice.tsx');
    view = await mount(createElement(Practice));
    await flush();
    expect(store.getState().practice).not.toBeNull();
    expect(coach()).not.toBeNull();
  });

  it('at the end it explains what happens next, and keeps or removes its two lines', async () => {
    await setPlan(OLD);
    practice.startPractice();
    await act(async () => store.update((s) => ({ practice: s.practice ? { ...s.practice, startedAt: new Date(2026, 10, 13, 9, 0).getTime() } : null })));
    await setPlan(FULL);
    const { default: Practice } = await import('../../src/views/tutorial/Practice.tsx');
    view = await mount(createElement(Practice));
    const x = i18n.t().areas.practice;
    expect(coach()?.textContent).toContain(x.done.title);
    expect(coach()?.textContent).toContain(x.done.again);
    await click(buttonByText(x.done.remove, coach() ?? document));
    const dialog = store.getState().dialog;
    if (dialog?.kind !== 'confirm') throw new Error('no confirmation');
    await act(async () => void (await dialog.onConfirm()));
    const ops = (edits.applyEdit.mock.calls[0] as unknown as [Array<{ op: string; uid: string; steps: string }>])[0];
    const lanes = store.getState().data!.plan.lanes;
    expect(ops.map((o) => o.op)).toEqual(['line.delete', 'line.delete']);
    expect(ops.map((o) => o.uid).sort()).toEqual([lanes.find((l) => l.id === 'DIN')!.uid, lanes.find((l) => l.id === 'GUE')!.uid].sort());
    expect(ops.every((o) => o.steps === 'delete')).toBe(true);
    expect(store.getState().practice).toBeNull();
  });

  it('«Keep it» ends the practice and leaves the plan as it is', async () => {
    await setPlan(OLD);
    practice.startPractice();
    await act(async () => store.update((s) => ({ practice: s.practice ? { ...s.practice, startedAt: new Date(2026, 10, 13, 9, 0).getTime() } : null })));
    await setPlan(FULL);
    const { default: Practice } = await import('../../src/views/tutorial/Practice.tsx');
    view = await mount(createElement(Practice));
    await click(buttonByText(i18n.t().areas.practice.done.keep, coach() ?? document));
    expect(store.getState().practice).toBeNull();
    expect(edits.applyEdit).not.toHaveBeenCalled();
  });
});
