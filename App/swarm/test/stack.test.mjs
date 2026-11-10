import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => readFileSync(resolve(root, name), 'utf8');

describe('declarative HA invariants', () => {
  const stack = read('stack.yml');
  it('provides one independent TLS edge per labelled host', () => {
    assert.match(stack, /gateway:\n[\s\S]+?mode: global/);
    assert.match(stack, /node\.labels\.actionplan\.edge == true/);
    assert.match(stack, /target: 8443/);
    assert.match(stack, /mode: host/);
    assert.match(stack, /TLS_CERT_FILE: \/run\/secrets\/tls_cert/);
    assert.match(stack, /TLS_KEY_FILE: \/run\/secrets\/tls_key/);
  });
  it('pins image references and distributes API and web with stop-first rollback', () => {
    assert.match(stack, /SWARM_API_IMAGE/);
    assert.match(stack, /SWARM_WEB_IMAGE/);
    assert.match(stack, /max_replicas_per_node: 1/g);
    assert.equal((stack.match(/failure_action: rollback/g) || []).length, 3);
    assert.match(stack, /stop_grace_period: 120s/);
    assert.match(stack, /LOCAL_BACKUP_FILES: 'false'/);
    assert.doesNotMatch(stack, /volumes:/);
  });
  it('requires secrets for database, S3, gateway and admin', () => {
    for (const key of ['ADMIN_PASSWORD_FILE', 'DB_PASSWORD_FILE', 'S3_ACCESS_KEY_FILE', 'S3_SECRET_KEY_FILE', 'GATEWAY_KEY_FILE']) assert.match(stack, new RegExp(key + ':'));
    assert.doesNotMatch(stack, /\bDB_PASSWORD: \$\{/);
    assert.doesNotMatch(stack, /\bS3_SECRET_KEY: \$\{/);
  });
  it('has additional ingress health probes that require live API and web', () => {
    const check = read('keepalived/check-edge.sh');
    for (const path of ['/gateway-health', '/readyz', '/api/ready']) assert.ok(check.includes(path));
    assert.match(check, /--resolve/);
    assert.doesNotMatch(check, /--insecure|--no-check-certificate/);
  });
});
