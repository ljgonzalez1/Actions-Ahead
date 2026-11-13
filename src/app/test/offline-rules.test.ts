import './offline/env.ts';
import { AUTO_REPLAY_MAX_S, FORMAT_VERSION, SECOND_MS } from '@plan/config';
import type { Change } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import { offlineEditSupport, withinReplayWindow, type SyncHelloResponse } from '@plan/core/offline';
import { describe, expect, it } from 'vitest';

/**
 * REQ_OFFLINE_SYNC · the pure decisions of the reconciliation: the six-hour rule at its
 * edges, every compatibility check of the hello, and the base each command is sent on (its own
 * replayed changes never look like someone else's; another device's change of the same thing is
 * never skipped).
 */

const { decideReplay, editBase, intentVersion, noOwnChanges } = await import('../src/app/offline/eligibility.ts');
type Entry = Parameters<typeof decideReplay>[1][number];

const ACC = 'A'.repeat(64);
const PLAN = 'P'.repeat(64);
const DEV = '11111111-1111-4111-8111-111111111111';
const EPOCH = 'e'.repeat(32);
const U = (c: string) => c.repeat(64);

const hello = (over: Partial<SyncHelloResponse> = {}, anchor: Partial<SyncHelloResponse['anchor']> = {}): SyncHelloResponse => ({
  serverTime: '2026-11-09T18:00:00.000Z',
  serverTimeMs: 0,
  epoch: EPOCH,
  account: ACC,
  plan: { uid: PLAN, rev: 4, seq: 9, hash: 'h9' },
  device: { uuid: DEV },
  compatible: { commandVersions: [1], formatVersion: FORMAT_VERSION, ready: true },
  anchor: { verdict: 'fresh', elapsedMs: 1000, confirmedAt: '2026-11-09T12:00:00.000Z', ...anchor },
  next: { token: 't', serverTime: '', rev: 4, epoch: EPOCH },
  ...over,
});

const entry = (over: Partial<Entry> = {}): Entry =>
  ({
    opId: 'x',
    scope: `${ACC}|${PLAN}`,
    accountUid: ACC,
    planUid: PLAN,
    deviceUuid: DEV,
    order: 1,
    commandVersion: 1,
    command: { kind: 'edit', ops: [] },
    targets: [],
    baseRev: 1,
    baseHead: null,
    baseEpoch: EPOCH,
    createdAt: '',
    status: 'pending',
    attempts: 0,
    uncertain: false,
    previousOpIds: [],
    conflict: null,
    review: null,
    replaces: null,
    before: {},
    ...over,
  }) as Entry;
const ctx = { accountUid: ACC, planUid: PLAN, deviceUuid: DEV };

describe('the six-hour rule (0 ≤ elapsed ≤ 21 600 s, inclusive)', () => {
  it.each([
    [-1, false],
    [0, true],
    [(AUTO_REPLAY_MAX_S - 1) * SECOND_MS, true],
    [AUTO_REPLAY_MAX_S * SECOND_MS, true],
    [AUTO_REPLAY_MAX_S * SECOND_MS + 1, false],
    [(AUTO_REPLAY_MAX_S + 1) * SECOND_MS, false],
    [Number.NaN, false],
    [null, false],
  ])('elapsed %s ms → %s', (ms, ok) => {
    expect(withinReplayWindow(ms)).toBe(ok);
  });
});

describe('decideReplay: every check of the hello', () => {
  it('everything matches and the anchor is fresh: replay', () => {
    expect(decideReplay(hello({}, { elapsedMs: 21_599_000 }), [entry()], ctx)).toEqual({ ok: true, elapsedMs: 21_599_000 });
    expect(decideReplay(hello({}, { elapsedMs: 21_600_000 }), [entry()], ctx)).toEqual({ ok: true, elapsedMs: 21_600_000 });
  });

  it('a «fresh» verdict with a number over six hours is not trusted', () => {
    expect(decideReplay(hello({}, { elapsedMs: 21_601_000 }), [entry()], ctx)).toMatchObject({ ok: false, reason: 'stale' });
  });

  it.each([
    ['stale', 'stale'],
    ['missing', 'missing-anchor'],
    ['invalid', 'invalid-anchor'],
    ['scope', 'scope'],
    ['epoch', 'epoch'],
    ['clock', 'clock'],
  ] as const)('anchor «%s» → review «%s»', (verdict, reason) => {
    expect(decideReplay(hello({}, { verdict, elapsedMs: verdict === 'stale' ? 21_601_000 : null }), [entry()], ctx)).toMatchObject({ ok: false, reason });
  });

  it('another account, device or plan on the server side: review', () => {
    expect(decideReplay(hello({ account: U('B') }), [entry()], ctx)).toMatchObject({ reason: 'account' });
    expect(decideReplay(hello({ device: { uuid: '22222222-2222-4222-8222-222222222222' } }), [entry()], ctx)).toMatchObject({ reason: 'device' });
    expect(decideReplay(hello({ plan: { uid: U('Q'), rev: 1, seq: 1, hash: '' } }), [entry()], ctx)).toMatchObject({ reason: 'plan' });
  });

  it('commands of another scope, epoch or version: review', () => {
    expect(decideReplay(hello(), [entry({ accountUid: U('B') })], ctx)).toMatchObject({ reason: 'scope' });
    expect(decideReplay(hello(), [entry({ deviceUuid: '33333333-3333-4333-8333-333333333333' })], ctx)).toMatchObject({ reason: 'device' });
    expect(decideReplay(hello(), [entry({ baseEpoch: 'f'.repeat(32) })], ctx)).toMatchObject({ reason: 'epoch' });
    expect(decideReplay(hello(), [entry({ baseEpoch: null })], ctx)).toMatchObject({ reason: 'epoch' });
    expect(decideReplay(hello(), [entry({ commandVersion: 2 })], ctx)).toMatchObject({ reason: 'version' });
  });

  it('the deployment has not finished its migrations: wait (no write, no review)', () => {
    expect(decideReplay(hello({ compatible: { commandVersions: [1], formatVersion: FORMAT_VERSION, ready: false } }), [entry()], ctx)).toEqual({ ok: false, wait: true });
  });
});

const upd = (uid: string): EditOp[] => [{ op: 'step.update', uid, set: { title: 'x' } } as EditOp];
const plan = (rev: number, ops: EditOp[] | null): Change => ({ kind: 'plan', rev, ops, reason: 'edit', seq: rev }) as Change;

describe('editBase: the revision an edit is sent on', () => {
  it('nothing happened since: its own base', () => {
    expect(editBase({ baseRev: 4 }, upd(U('a')), 4, noOwnChanges(), null)).toBe(4);
  });

  it('only this device replayed changes since: the current revision (two edits of the same step in order)', () => {
    expect(editBase({ baseRev: 4 }, upd(U('a')), 6, { revs: [5, 6], versions: {} }, null)).toBe(6);
  });

  it('another device changed something else: the current revision (checked with the log)', () => {
    expect(editBase({ baseRev: 4 }, upd(U('a')), 6, { revs: [6], versions: {} }, [plan(5, upd(U('b'))), plan(6, upd(U('a')))])).toBe(6);
  });

  it('another device changed the same step: its own base (the server says conflict)', () => {
    expect(editBase({ baseRev: 4 }, upd(U('a')), 5, noOwnChanges(), [plan(5, upd(U('a')))])).toBe(4);
  });

  it('a whole plan replaced, a log that cannot tell, or a revision missing from the log: its own base', () => {
    expect(editBase({ baseRev: 4 }, upd(U('a')), 5, noOwnChanges(), [plan(5, null)])).toBe(4);
    expect(editBase({ baseRev: 4 }, upd(U('a')), 5, noOwnChanges(), null)).toBe(4);
    expect(editBase({ baseRev: 4 }, upd(U('a')), 6, noOwnChanges(), [plan(6, upd(U('b')))])).toBe(4);
  });
});

describe('intentVersion: the version a progress command is sent with', () => {
  it('continues from its own replayed versions only', () => {
    expect(intentVersion(U('a'), 3, noOwnChanges())).toBe(3);
    expect(intentVersion(U('a'), 3, { revs: [], versions: { [U('a')]: [[3, 4]] } })).toBe(4);
    expect(
      intentVersion(U('a'), 3, {
        revs: [],
        versions: {
          [U('a')]: [
            [3, 4],
            [4, 5],
          ],
        },
      }),
    ).toBe(5);
    // A version raised by someone else is never skipped
    expect(intentVersion(U('a'), 3, { revs: [], versions: { [U('a')]: [[7, 8]] } })).toBe(3);
  });
});

describe('what can be queued offline', () => {
  it('fields of a step: yes; moving, deleting, creating, renaming a key, tabs: no', () => {
    expect(offlineEditSupport(upd(U('a')))).toEqual({ ok: true });
    expect(offlineEditSupport([])).toEqual({ ok: false, reason: 'empty' });
    expect(offlineEditSupport([{ op: 'step.update', uid: U('a'), set: { id: 'NEW_ONE' } } as EditOp])).toEqual({ ok: false, reason: 'key-rename' });
    for (const op of [
      { op: 'step.delete', uid: U('a') },
      { op: 'step.move', uid: U('a'), line: U('l') },
      { op: 'line.update', uid: U('l'), set: { name: 'x' } },
      { op: 'step.create', line: U('l'), step: { title: 'x' } },
    ] as EditOp[])
      expect(offlineEditSupport([op])).toEqual({ ok: false, reason: 'operation' });
  });
});
