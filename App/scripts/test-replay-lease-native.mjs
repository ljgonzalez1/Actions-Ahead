import test from 'node:test';
import assert from 'node:assert/strict';
import { claimLease, renewLease, leaseOwned, REPLAY_LEASE_MS } from '../web/src/app/replayLease.ts';

test('only one cross-tab lease owner at a time', () => {
  const a = claimLease(null, 'tab-a', 1000);
  assert.ok(a);
  assert.equal(claimLease(a, 'tab-b', 1001), null);
  assert.equal(leaseOwned(a, 'tab-a', 1001), true);
  assert.equal(leaseOwned(a, 'tab-b', 1001), false);
});
test('renewal requires current owner, cannot revive an expired lease', () => {
  const first = claimLease(null, 'a', 1000);
  assert.ok(first);
  assert.equal(renewLease(first, 'b', 1001), null);
  assert.equal(renewLease(first, 'a', first.until), null);
  const extended = renewLease(first, 'a', 2000);
  assert.deepEqual(extended, { token: 'a', until: 2000 + REPLAY_LEASE_MS });
});
test('new owner may claim only after expiration; old owner cannot renew it', () => {
  const first = claimLease(null, 'old', 1000);
  assert.ok(first);
  const second = claimLease(first, 'new', first.until);
  assert.ok(second);
  assert.equal(renewLease(second, 'old', second.until - 1), null);
  assert.equal(leaseOwned(second, 'old', second.until - 1), false);
});
test('invalid inputs fail closed', () => {
  assert.equal(claimLease(null, '', 1), null);
  assert.equal(claimLease(null, 'x', Number.NaN), null);
  assert.equal(claimLease({ token: 'old', until: NaN }, 'x', 1000), null);
});
