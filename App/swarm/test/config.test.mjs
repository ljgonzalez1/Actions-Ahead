import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseDotEnv, validateSwarm, secretBindings, secretFingerprint } from '../config.mjs';

const image = (name) => `registry.example.net/plan/${name}@sha256:${createHash('sha256').update(name).digest('hex')}`;
const base = () => ({
  ADMIN_USERNAME: 'operator', ADMIN_PASSWORD: 'strong-secret-operator-37', DB_HOST: 'db.example.net', DB_NAME: 'plan', DB_USER: 'plan', DB_PASSWORD: 'strong-database-73', DB_SSL: 'require',
  S3_ENDPOINT: 'https://storage.example.net', S3_REGION: 'us-east-1', S3_BUCKET: 'plan-bucket', S3_ACCESS_KEY: 'longaccesscredential', S3_SECRET_KEY: 'long-secret-12345',
  GATEWAY_SECRET: '0123456789abcdefghijklmnopqrstuvwxyzABCDEF',
  PUBLIC_URL: 'https://plan.example.net', API_PUBLIC_URL: 'https://api.example.net',
  ALLOWED_HOSTS: 'plan.example.net,api.example.net', CORS_ORIGINS: 'https://plan.example.net', CROSS_ORIGIN_COOKIES: 'true',
  SWARM_API_IMAGE: image('api'), SWARM_WEB_IMAGE: image('web'), SWARM_GATEWAY_IMAGE: image('gateway'),
  SWARM_TLS_CERT_PATH: '/opt/certs/fullchain.pem', SWARM_TLS_KEY_PATH: '/opt/certs/privkey.pem',
});

describe('swarm configuration', () => {
  it('parses .env without executing shell metacharacters', () => {
    const parsed = parseDotEnv(`\n# Comment\nX=an&important&value # after value\nY='safe ! shell $(ignored)'\n`);
    assert.equal(parsed.X, 'an&important&value');
    assert.equal(parsed.Y, 'safe ! shell $(ignored)');
    assert.throws(() => parseDotEnv('X=$(rm -rf /)\nX=again'), /Duplicate/);
    assert.throws(() => parseDotEnv('garbage text'), /assignment/);
    assert.throws(() => parseDotEnv('X="unterminated'), /quoted/);
    assert.throws(() => parseDotEnv('X="a\\nb"'), /Invalid value/);
  });
  it('accepts separate HTTPS origins with a bounded CORS allowlist and immutable images', () => {
    const v = validateSwarm(base());
    assert.equal(v.split, true);
    assert.equal(v.apiReplicas, 3);
    assert.equal(v.frontendHost, 'plan.example.net');
  });
  it('accepts a single origin without cross-origin cookies', () => {
    const input = base();
    input.API_PUBLIC_URL = '';
    input.CROSS_ORIGIN_COOKIES = 'false';
    input.CORS_ORIGINS = '*';
    assert.equal(validateSwarm(input).split, false);
  });
  it('rejects insecure credentialed CORS, plaintext DB and S3, missing hosts and mutable images', () => {
    const failed = (patch, message) => assert.throws(() => validateSwarm({ ...base(), ...patch }), message);
    failed({ CORS_ORIGINS: '*' }, /CORS_ORIGINS/);
    failed({ CROSS_ORIGIN_COOKIES: 'false' }, /CROSS_ORIGIN_COOKIES/);
    failed({ CORS_ORIGINS: 'http://plan.example.net' }, /CORS_ORIGINS/);
    failed({ DB_SSL: 'false' }, /DB_SSL/);
    failed({ DB_HOST: 'db' }, /external/);
    failed({ S3_ENDPOINT: 'http://storage.example.net' }, /HTTPS/);
    failed({ S3_ENDPOINT: 'http://s3:7070' }, /HTTPS/);
    failed({ SWARM_API_IMAGE: 'registry.example.net/plan/api:latest' }, /immutable/);
    failed({ ALLOWED_HOSTS: 'plan.example.net' }, /ALLOWED_HOSTS/);
    failed({ SWARM_API_REPLICAS: '1' }, /2 to 64/);
    failed({ GATEWAY_SECRET: 'change-this-gateway' }, /nonexample/);
    failed({ SWARM_GATEWAY_PORT: '0' }, /SWARM_GATEWAY_PORT/);
    failed({ SWARM_GATEWAY_PORT: '65536' }, /SWARM_GATEWAY_PORT/);
  });
  it('includes only active optional secrets in the overlay files', () => {
    const input = base();
    const secrets = Object.fromEntries(['ADMIN_PASSWORD', 'DB_PASSWORD', 'S3_ACCESS_KEY', 'S3_SECRET_KEY', 'GATEWAY_SECRET', 'TLS_CERT', 'TLS_KEY'].map((key) => [key, { name: key.toLowerCase() }]));
    assert.equal(secretBindings(input, secrets).optional.length, 0);
    input.SMTP_PASSWORD = 'mail-pass';
    secrets.SMTP_PASSWORD = { name: 'smtp' };
    assert.deepEqual(secretBindings(input, secrets).optional, ['optional-smtp.yml']);
    assert.equal(secretBindings(input, secrets).vars.SWARM_SMTP_PASSWORD_SECRET, 'smtp');
    input.DB_SSL_CA_FILE = '/etc/pki/ca.pem';
    secrets.DB_CA = { name: 'db_ca_v1' };
    assert.deepEqual(secretBindings(input, secrets).optional, ['optional-db-ca.yml', 'optional-smtp.yml']);
    assert.equal(secretBindings(input, secrets).vars.SWARM_DB_CA_SECRET, 'db_ca_v1');
    assert.throws(() => secretBindings(input, { ...secrets, SMTP_PASSWORD: undefined }), /Missing Docker secret/);
  });
  it('does not publish an unkeyed fingerprint of a guessable password', () => {
    const key = 'e0'.repeat(32);
    const actual = secretFingerprint(key, 'ADMIN_PASSWORD', 'password');
    assert.notEqual(actual, createHash('sha256').update('password').digest('hex'));
    assert.notEqual(actual, secretFingerprint('00'.repeat(32), 'ADMIN_PASSWORD', 'password'));
    assert.notEqual(actual, secretFingerprint(key, 'JWT_SECRET', 'password'));
  });
});
