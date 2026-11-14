import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { smtpKey, encryptSmtpCredentials, decryptSmtpCredentials } from '../api/src/services/smtpCrypto.ts';
import { MAX_ADMIN_SMTP_BODY, validAdminSmtpBody, adminSmtpBodyHtml } from '../api/src/services/smtpBody.ts';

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
  // Alter the decoded ciphertext, not the last base64url characters: those
  // may encode only unused padding bits or accidentally equal the original.
  const altered = Buffer.from(data, 'base64url');
  assert.ok(altered.length > 0);
  altered[0] ^= 0x01;
  const modified = altered.toString('base64url');
  assert.notEqual(modified, data);
  assert.throws(() => decryptSmtpCredentials(key, `${version}.${iv}.${tag}.${modified}`));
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


test('admin SMTP accepts multiline message bodies without allowing header or control injection', () => {
  const text = 'Hello <user>!\r\nSecond & third\nLast\tline';
  assert.equal(validAdminSmtpBody(text), true);
  assert.equal(adminSmtpBodyHtml(text), '<p>Hello &lt;user&gt;!<br>Second &amp; third<br>Last\tline</p>');
  for (const invalid of ['', ' \n ', 'bad\u0000data', 'bad\u001bdata', 'bad\rdata', 'x'.repeat(MAX_ADMIN_SMTP_BODY + 1)]) {
    assert.equal(validAdminSmtpBody(invalid), false);
  }
  assert.equal(validAdminSmtpBody('x'.repeat(MAX_ADMIN_SMTP_BODY)), true);
});
