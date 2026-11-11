import { describe, expect, it } from 'vitest';
import { claimLease, leaseOwned, renewLease, REPLAY_LEASE_MS } from '../src/app/replayLease.ts';

describe('cross-tab offline replay ownership', () => {
  it('permits at most one claimant until its lease expires', () => {
    const first = claimLease(null, 'first-tab', 1000);
    expect(first).toEqual({ token: 'first-tab', until: 1000 + REPLAY_LEASE_MS });
    expect(claimLease(first, 'second-tab', 1001)).toBeNull();
    expect(claimLease(first, 'second-tab', first!.until)?.token).toBe('second-tab');
  });
  it('does not allow a losing tab to release or extend an acquired lease', () => {
    const first = claimLease(null, 'a', 1000)!;
    expect(renewLease(first, 'b', 1001)).toBeNull();
    expect(leaseOwned(first, 'b', 1001)).toBe(false);
    expect(renewLease(first, 'a', 1001)?.until).toBe(1001 + REPLAY_LEASE_MS);
    expect(renewLease(first, 'a', first.until)).toBeNull();
  });
  it('never grants ownership to invalid or clock-expired tokens', () => {
    expect(claimLease(null, '', 1000)).toBeNull();
    expect(claimLease(null, 'a', NaN)).toBeNull();
    expect(leaseOwned({ token: 'a', until: 500 }, 'a', 500)).toBe(false);
    expect(leaseOwned({ token: 'a', until: 500 }, 'a', 499)).toBe(true);
  });
});
