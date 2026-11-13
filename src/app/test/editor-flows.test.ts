import { localeSync } from '@plan/i18n/all';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_FORCE_STATE, REQ_CANCEL_NODE, REQ_DOING_UI (runtime of the commands), REQ_NAVIGATE_ON_CREATE
 * (openCreateNode), REQ_SLIDER_VIEW / REQ_MONEY_CONTROLS (accessible markup of the controls).
 * The network is replaced: `runIntent` and the commit transport are spies.
 */

const en = localeSync('en_US');
vi.mock('../src/i18n/index.ts', () => ({ t: () => en.m, fmt: () => en.fmt, useI18n: () => en }));
const runIntent = vi.fn(async () => undefined);
vi.mock('../src/app/progress.ts', () => ({ runIntent: (...a: unknown[]) => runIntent(...(a as [])) }));
const sendCommand = vi.fn();
const requestJson = vi.fn();
vi.mock('../src/app/offline/transport.ts', () => ({ sendCommand: (...a: unknown[]) => sendCommand(...a), requestJson: (...a: unknown[]) => requestJson(...a) }));
vi.mock('../src/app/sync.ts', () => ({ advanceHead: () => undefined }));
const showSnack = vi.fn();
vi.mock('../src/app/ui.ts', async (original) => ({ ...(await original<typeof import('../src/app/ui.ts')>()), showSnack: (...a: unknown[]) => showSnack(...a) }));

let store: typeof import('../src/app/store.ts');
let runner: typeof import('../src/views/sheet/stepCommandRunner.ts');
let create: typeof import('../src/views/editor/createNode.ts');
let http: typeof import('../src/app/http.ts');

const TEXT = `format: ${FORMAT_VERSION}
plan:
  title: House
  start: "2026-11-01"
lines:
  - id: HOUSE
    name: House
    steps:
      - { id: PAINT, title: Paint }
      - { id: DRY, title: Dry, requires: PAINT }
      - { id: BLOQ, title: Ask for the permit, blocked: "The signature is missing" }
`;

beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  g['window'] = globalThis;
  g['matchMedia'] = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
  g['document'] ??= { documentElement: {}, cookie: '', addEventListener: () => undefined, visibilityState: 'visible' };
  store = await import('../src/app/store.ts');
  const planMod = await import('../src/app/plan.ts');
  runner = await import('../src/views/sheet/stepCommandRunner.ts');
  create = await import('../src/views/editor/createNode.ts');
  http = await import('../src/app/http.ts');
  const { loadPlanText } = await import('@plan/core/file');
  const r = loadPlanText(TEXT);
  if (!r.document) throw new Error('fixture');
  store.update({ data: planMod.compile(r.document, []) });
});

beforeEach(() => {
  runIntent.mockClear();
  sendCommand.mockReset();
  requestJson.mockReset();
  runner.resetStepCommandsForTests();
  store.update({ share: null, nodes: {}, editor: null, conn: 'online' as never });
});

const command = (id: string, cmd: string) => {
  const c = runner.currentStepCommands(id).find((x) => x.id === cmd);
  if (!c) throw new Error(`${id}: no ${cmd}`);
  return c;
};

describe('the commands at run time', () => {
  it('«Cancel» opens its effects first; closing the dialog sends nothing', () => {
    runner.requestStepCommand('PAINT', command('PAINT', 'cancel'));
    const d = runner.getStepCommandDialog();
    expect(d?.command.id).toBe('cancel');
    expect(d?.preview?.effects.nowExcluded).toContain('DRY');
    runner.dismissStepCommand();
    expect(runner.getStepCommandDialog()).toBeNull();
    expect(runIntent).not.toHaveBeenCalled();
  });

  it('confirming sends the intent; when the state does not change the sheet is told', async () => {
    runner.requestStepCommand('PAINT', command('PAINT', 'cancel'));
    await runner.confirmStepCommand('');
    expect(runIntent).toHaveBeenCalledWith({ type: 'cancel', nodeId: 'PAINT' }, { quiet: true });
    const uid = store.getState().data!.plan.nodes['PAINT']!.uid;
    expect(runner.getStepCommandNote(uid)).toEqual({ kind: 'rejected', text: en.m.areas.editor.commands.notApplied });
  });

  it('«Mark as failed» computes its effects when its dialog opens', () => {
    runner.requestStepCommand('PAINT', command('PAINT', 'fail'));
    expect(runner.getStepCommandDialog()?.preview?.to).toBe('failed');
  });

  it('a forced completion goes to the transition route; «review it again» takes the server’s preview, then it is recorded once', async () => {
    const forced = command('BLOQ', 'complete-forced');
    const uid = store.getState().data!.plan.nodes['BLOQ']!.uid;
    const outcome = runner.requestForcedTransition({ nodeId: 'BLOQ', to: 'done', preview: forced.preview });
    sendCommand.mockRejectedValueOnce(new http.ApiError(409, 'transition-reconfirm' as never, 'changed'));
    // The server's preview: step uids, its own digest
    const p = forced.preview!;
    requestJson.mockResolvedValueOnce({ preview: { ...p, nodeId: uid, digest: 'server-digest', effects: { ...p.effects, nowAvailable: [] } }, rev: 3, version: 0 });
    await runner.confirmStepCommand('  signature  in  progress ');
    const [method, path, body] = sendCommand.mock.calls[0] as [string, string, Record<string, unknown>];
    expect([method, path]).toEqual(['POST', '/api/state/transition']);
    expect(body).toMatchObject({ nodeId: uid, to: 'done', confirmed: ['blocked'], digest: p.digest, version: 0, reason: 'signature in progress' });
    expect(requestJson).toHaveBeenCalledWith('POST', '/api/state/transition/preview', { nodeId: uid, to: 'done' }, expect.anything());
    const d = runner.getStepCommandDialog();
    expect(d?.reconfirm).toBe(true);
    expect(d?.preview?.digest).toBe('server-digest');
    expect(d?.preview?.nodeId).toBe('BLOQ');
    sendCommand.mockResolvedValueOnce({ records: {}, preview: {}, audit: {}, seq: 1, hash: 'h' });
    await runner.confirmStepCommand('');
    expect((sendCommand.mock.calls[1]![2] as Record<string, unknown>)['digest']).toBe('server-digest');
    expect(runner.getStepCommandDialog()).toBeNull();
    expect(showSnack).toHaveBeenCalledWith(en.m.areas.editor.force.recorded({ title: 'Ask for the permit' }));
    await expect(outcome).resolves.toBe('done');
    expect(sendCommand).toHaveBeenCalledTimes(2);
  });

  it('«review it again» commits for the version of the server’s preview, not the one this copy still has (no 409 loop)', async () => {
    const forced = command('BLOQ', 'complete-forced');
    const uid = store.getState().data!.plan.nodes['BLOQ']!.uid;
    const outcome = runner.requestForcedTransition({ nodeId: 'BLOQ', to: 'done', preview: forced.preview });
    sendCommand.mockRejectedValueOnce(new http.ApiError(409, 'state-conflict' as never, 'changed elsewhere'));
    const p = forced.preview!;
    requestJson.mockResolvedValueOnce({ preview: { ...p, nodeId: uid, digest: 'server-digest-7' }, rev: 4, version: 7 });
    await runner.confirmStepCommand('');
    expect((sendCommand.mock.calls[0]![2] as Record<string, unknown>)['version']).toBe(0);
    expect(runner.getStepCommandDialog()?.version).toBe(7);
    sendCommand.mockResolvedValueOnce({ records: {}, preview: {}, audit: {}, seq: 2, hash: 'h2' });
    await runner.confirmStepCommand('');
    expect(sendCommand.mock.calls[1]?.[2]).toMatchObject({ digest: 'server-digest-7', version: 7 });
    await expect(outcome).resolves.toBe('done');
  });

  it('a rule that became unforceable on the server is explained, nothing is sent again', async () => {
    runner.requestStepCommand('BLOQ', command('BLOQ', 'complete-forced'));
    sendCommand.mockRejectedValueOnce(new http.ApiError(409, 'exclusive-occupied' as never, 'occupied'));
    requestJson.mockRejectedValueOnce(new Error('offline'));
    await runner.confirmStepCommand('');
    expect(runner.getStepCommandDialog()?.error).toBe(en.m.areas.editor.force.forbidden);
    expect(sendCommand).toHaveBeenCalledTimes(1);
  });

  it('cancelling a forced transition keeps the state and says so to whoever asked', async () => {
    const outcome = runner.requestForcedTransition({ nodeId: 'BLOQ', to: 'doing' });
    expect(runner.getStepCommandDialog()?.preview?.exceptionsNeeded).toEqual(['blocked']);
    runner.dismissStepCommand();
    await expect(outcome).resolves.toBe('cancelled');
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('offline, an exception is not sent (the server must revalidate it)', async () => {
    store.update({ conn: 'offline' as never });
    runner.requestStepCommand('BLOQ', command('BLOQ', 'complete-forced'));
    await runner.confirmStepCommand('');
    expect(runner.getStepCommandDialog()?.error).toBe(en.m.areas.editor.force.needsConnection);
    expect(sendCommand).not.toHaveBeenCalled();
  });

  it('a shared link offers no commands and no forced transition', async () => {
    store.update({ share: { token: 't' } as never });
    expect(runner.currentStepCommands('PAINT')).toEqual([]);
    await expect(runner.requestForcedTransition({ nodeId: 'BLOQ', to: 'done' })).resolves.toBe('cancelled');
  });
});

describe('REQ_NAVIGATE_ON_CREATE · openCreateNode', () => {
  it('opens the common editor with the context; a shared link creates nothing', () => {
    const lane = store.getState().data!.plan.lanes.find((l) => l.id === 'HOUSE')!.uid;
    expect(create.openCreateNode({ date: '2026-12-03', allDay: true, lineUid: lane })).toBe(true);
    expect(store.getState().editor).toEqual({ kind: 'create', request: { date: '2026-12-03', allDay: true, lineUid: lane } });
    store.update({ share: { token: 't' } as never, editor: null });
    expect(create.openCreateNode({ date: '2026-12-03' })).toBe(false);
    expect(store.getState().editor).toBeNull();
  });

  it('a slot chosen in another zone becomes this device’s wall time; all-day dates never move', () => {
    const r = create.localizeRequest({ date: '2026-12-31', time: '23:30', endTime: '01:00', endDate: '2027-01-01', zone: 'America/Santiago' }, 'Europe/Madrid');
    expect(r).toMatchObject({ date: '2027-01-01', time: '03:30', endDate: '2027-01-01', endTime: '05:00' });
    expect(create.localizeRequest({ date: '2026-12-31', allDay: true, zone: 'America/Santiago' }, 'Europe/Madrid')).toEqual({ date: '2026-12-31', allDay: true, zone: 'America/Santiago' });
    expect(create.localizeRequest({ date: '2026-12-31', time: '10:00', zone: 'Europe/Madrid' }, 'Europe/Madrid').time).toBe('10:00');
    expect(create.localizeRequest({ date: '2026-12-31', time: '10:00', zone: 'Not/AZone' }, 'Europe/Madrid').time).toBe('10:00');
  });
});

describe('accessible markup of the controls (server-rendered, no DOM needed)', () => {
  it('two thumbs: role slider, names, values and readable texts; marks named in the legend', async () => {
    const { RangeSlider } = await import('../src/views/ui/controls/RangeSlider.tsx');
    const html = renderToStaticMarkup(
      createElement(RangeSlider, {
        thumbs: [
          { id: 'from', label: 'Start', position: 0.25, value: 100, min: 0, max: 400, valueText: '4:30 PM' },
          { id: 'to', label: 'End', position: 0.75, value: 300, min: 100, max: 400, valueText: '6:30 PM' },
        ],
        marks: [{ id: 'l', position: 0.9, label: 'Hard deadline: 7:00 PM', kind: 'limit' }],
        band: { from: 0.25, to: 0.75, kind: 'window' },
        keyValue: () => null,
        positionValue: () => 0,
        onCommit: () => undefined,
      }),
    );
    expect(html.match(/role="slider"/g)).toHaveLength(2);
    expect(html).toContain('aria-valuetext="Start: 4:30 PM"');
    expect(html).toContain('aria-valuetext="End: 6:30 PM"');
    expect(html).toContain('aria-valuemin="100"');
    expect(html).toContain('rs-band is-window');
    expect(html).toContain('Hard deadline: 7:00 PM');
  });

  it('an amount above the target: the thumb is marked and the value is not cut', async () => {
    const { AmountControl } = await import('../src/views/ui/controls/AmountControl.tsx');
    const html = renderToStaticMarkup(
      createElement(AmountControl, {
        label: 'Amount',
        value: 200000,
        onChange: () => undefined,
        scale: { min: 0, max: 150000, step: 2000 },
        target: 150000,
        read: () => ({ ok: true as const, value: 0 }),
        write: (v: number) => String(v),
        show: (v: number) => `$${v}`,
      }),
    );
    expect(html).toContain('is-exceeding');
    expect(html).toContain('value="200000"');
    expect(html).toContain('aria-valuenow="200000"');
    expect(html).toContain(en.m.areas.editor.amount.excess);
  });
});
