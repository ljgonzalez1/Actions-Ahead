import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registrationAvatar, avatarRevision, AVATAR_MAX_INPUT } from '../api/src/services/avatarPolicy.ts';

const dataUrl = (b, type = 'image/png') => `data:${type};base64,${b.toString('base64')}`;

test('optional account avatar does not require an upload', () => {
  assert.equal(registrationAvatar(undefined), null);
  assert.equal(registrationAvatar(null), null);
  assert.equal(registrationAvatar(''), null);
});
test('canonical image data is decoded without changes', () => {
  const data = Buffer.from('valid pixels will be validated by sharp');
  assert.deepEqual(registrationAvatar(dataUrl(data)), data);
});
test('rejects unknown format and active image content', () => {
  for (const type of ['image/svg+xml', 'image/gif', 'application/pdf'])
    assert.throws(() => registrationAvatar(dataUrl(Buffer.from('a'), type)), { code: 'avatar-invalid' });
});
test('rejects noncanonical and malformed base64', () => {
  for (const input of ['not an image', 'data:image/png;base64,A', 'data:image/png;base64,!!!!', 'data:image/jpeg;base64,', 1])
    assert.throws(() => registrationAvatar(input), { code: 'avatar-invalid' });
});
test('enforces strict decoded size', () => {
  const data = Buffer.alloc(AVATAR_MAX_INPUT + 1);
  assert.throws(() => registrationAvatar(dataUrl(data)), { code: 'avatar-invalid' });
});
test('accepts a payload exactly at the limit', () => {
  const data = Buffer.alloc(AVATAR_MAX_INPUT);
  assert.equal(registrationAvatar(dataUrl(data)).length, AVATAR_MAX_INPUT);
});
test('requires a nonnegative integer revision', () => {
  for (const input of [undefined, null, '1', -1, -2.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])
    assert.throws(() => avatarRevision(input), { code: 'avatar-revision' });
  assert.equal(avatarRevision(0), 0);
  assert.equal(avatarRevision(123), 123);
});
