import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { smtpKey, encryptSmtpCredentials, decryptSmtpCredentials } from '../api/src/services/smtpCrypto.ts';

const key = randomBytes(32);

test('SMTP key requires exactly 32 bytes of hexadecimal entropy', () => {
  assert.equal(smtpKey(null), null);
  assert.equal(smtpKey(key.toString('hex'))?.length, 32);
  for (const bad of ['', 'a'.repeat(63), 'z'.repeat(64), 'x'.repeat(66), 'abc\n'.repeat(16)]) {
    if (bad === '') assert.equal(smtpKey(bad), null);
    else assert.throws(() => smtpKey(bad));
  }
});

test('SMTP encryption round trips non-ASCII usernames and passwords', () => {
  const creds = { username: 'usuario.á@example.com', password: 'contraseña-🔐-123' };
  const ciphertext = encryptSmtpCredentials(key, creds);
  assert.deepEqual(decryptSmtpCredentials(key, ciphertext), creds);
  assert.ok(!ciphertext.includes(creds.username));
  assert.ok(!ciphertext.includes(creds.password));
});

test('SMTP credentials use randomized encryption: no repeated ciphertext', () => {
  const creds = { username: 'u', password: 'p' };
  assert.notEqual(encryptSmtpCredentials(key, creds), encryptSmtpCredentials(key, creds));
});

test('wrong encryption keys never reveal SMTP credentials', () => {
  const ciphertext = encryptSmtpCredentials(key, { username: 'u', password: 'p' });
  assert.throws(() => decryptSmtpCredentials(randomBytes(32), ciphertext));
});

test('ciphertext tampering fails integrity validation', () => {
  const ciphertext = encryptSmtpCredentials(key, { username: 'u', password: 'p' });
  const [version, iv, tag, data] = ciphertext.split('.');
  assert.throws(() => decryptSmtpCredentials(key, `${version}.${iv}.${tag}.${data.slice(0,-2)}AA`));
  assert.throws(() => decryptSmtpCredentials(key, `v2.${iv}.${tag}.${data}`));
  assert.throws(() => decryptSmtpCredentials(key, `${version}.${iv}.${tag}.${data}.extra`));
});

test('independent keys recover credentials only with the matching key', () => {
  const second = randomBytes(32);
  const a = encryptSmtpCredentials(key, { username: 'A', password: '1' });
  const b = encryptSmtpCredentials(second, { username: 'B', password: '2' });
  assert.deepEqual(decryptSmtpCredentials(key, a), { username: 'A', password: '1' });
  assert.deepEqual(decryptSmtpCredentials(second, b), { username: 'B', password: '2' });
  assert.throws(() => decryptSmtpCredentials(second, a));
  assert.throws(() => decryptSmtpCredentials(key, b));
});
