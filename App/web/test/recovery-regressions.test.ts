import { describe, expect, it, vi } from 'vitest';
import { OFFLINE_REPLAY_LIMIT_MS, withinReplayWindow, type OpInfo } from '@plan/core';
import { runAuthChange } from '../src/app/authChanges.ts';
import { activateSaveShortcut, DEFAULT_HOTKEYS, hotkeyAction } from '../src/app/hotkeys.ts';
import { decideOfflineReceipt } from '../src/app/offlineReceipt.ts';

const base = { seq: 12, hash: 'a'.repeat(64) };
const next = { seq: 13, hash: 'b'.repeat(64), rev: 7 };
const waitMs = 65_000;
const receipt = (status: OpInfo['status'], fields: Partial<OpInfo> = {}): OpInfo => ({ id: 'off-queue-1', httpStatus: null, result: null, status, ...fields });

describe('offline operation recovery', () => {
  it('abandons a stranded running receipt and opens review even after the replay window', () => {
    expect(decideOfflineReceipt(receipt('running', { ageMs: waitMs - 1 }), base, true, waitMs, false)).toEqual({ kind: 'wait' });
    expect(decideOfflineReceipt(receipt('running', { ageMs: waitMs }), base, true, waitMs, false)).toEqual({ kind: 'abandon' });
    const eligible = withinReplayWindow(1, OFFLINE_REPLAY_LIMIT_MS + 2);
    expect(eligible).toBe(false);
    expect(decideOfflineReceipt(receipt('running', { ageMs: 10 }), base, eligible, waitMs, false)).toEqual({ kind: 'abandon' });
    expect(decideOfflineReceipt(receipt('abandoned'), base, eligible, waitMs, false)).toEqual({ kind: 'review' });
  });

  it('waits for an applied receipt without a checkpoint, then recovers the finished answer', () => {
    expect(decideOfflineReceipt(receipt('applied', { ageMs: 10 }), base, true, waitMs, true)).toEqual({ kind: 'wait' });
    expect(decideOfflineReceipt(receipt('done', { ageMs: 30, result: next }), base, true, waitMs, true)).toEqual({ kind: 'confirm', head: next });
  });

  it('recovers an already committed checkpoint past the window without another write', () => {
    expect(decideOfflineReceipt(receipt('applied', { ageMs: waitMs, committedHead: next }), base, false, waitMs, false)).toEqual({ kind: 'confirm', head: next });
    expect(decideOfflineReceipt(receipt('done', { result: { ...next, records: {} } }), base, true, waitMs, false)).toEqual({ kind: 'review' });
  });
});

it('does not send a new login until a delayed logout has finished clearing the cookie', async () => {
  let cookie: string | undefined = 'old';
  let release: () => void = () => undefined;
  const delayed = new Promise<void>((resolve) => { release = resolve; });
  const logout = runAuthChange(async () => { await delayed; cookie = undefined; });
  const login = vi.fn(async () => { cookie = 'new'; });
  const signingIn = runAuthChange(login);
  await Promise.resolve();
  expect(login).not.toHaveBeenCalled();
  expect(cookie).toBe('old');
  release();
  await Promise.all([logout, signingIn]);
  expect(cookie).toBe('new');
  expect(login).toHaveBeenCalledOnce();
});

it('handles Command-S once for the dirty focused note and leaves other Meta shortcuts alone', () => {
  const event = { code: 'KeyS', key: 's', altKey: false, shiftKey: false, ctrlKey: false, metaKey: true, cancelable: true, preventDefault: vi.fn() };
  const note = { click: vi.fn() };
  expect(hotkeyAction(event, DEFAULT_HOTKEYS)).toBe('save');
  expect(activateSaveShortcut(event, note)).toBe(true);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(note.click).toHaveBeenCalledOnce();
  expect(hotkeyAction({ ...event, code: 'KeyE', key: 'e', shiftKey: true }, DEFAULT_HOTKEYS)).toBeUndefined();
  expect(activateSaveShortcut(event, null)).toBe(false);
});
