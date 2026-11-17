import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MUTATIONS, TARGETS, caSecret, copied, parseArgs } from '../build-gates.mjs';
import { FORBIDDEN, IMAGES, RUN_AS, parseArgs as imageArgs } from '../images.mjs';

describe('qa:build-gates', () => {
  it('builds every production image with code by default, or the ones asked for', () => {
    assert.deepEqual(parseArgs([]).only, ['backend', 'app', 'gateway']);
    assert.deepEqual(parseArgs(['--only=app']).only, ['app']);
    assert.throws(() => parseArgs(['--only=db']), /unknown target/);
  });
  it('injects one problem of each kind into the code both images build, with a marker to find in the log', () => {
    assert.deepEqual(MUTATIONS.map((m) => m.name), ['lint', 'typecheck', 'test']);
    for (const m of MUTATIONS) {
      assert.match(m.file, /^src\/shared\/core\//);
      assert.ok(m.marker instanceof RegExp);
    }
    assert.ok(MUTATIONS.find((m) => m.name === 'test').marker.test("Error: QA_INJECTED_TEST_FAILURE"));
    assert.ok(MUTATIONS.find((m) => m.name === 'typecheck').marker.test('src/qa-gate-type.ts(1,14): error TS2322: Type'));
    for (const t of Object.values(TARGETS)) assert.match(t.dockerfile, /^src\/[a-z]+\/Dockerfile$/);
  });
  it('gives every build the authority of a proxy that inspects TLS only when BUILD_CA_FILE names one', () => {
    assert.deepEqual(caSecret({}), []);
    assert.deepEqual(caSecret({ BUILD_CA_FILE: '  ' }), []);
    assert.deepEqual(caSecret({ BUILD_CA_FILE: import.meta.filename }), ['--secret', `id=build_ca,src=${import.meta.filename}`]);
    assert.throws(() => caSecret({ BUILD_CA_FILE: '/nonexistent/ca.pem' }), /does not exist/);
  });
  it('never copies the settings of an installation or its files', () => {
    assert.equal(copied('/r/.env', '/r'), false);
    assert.equal(copied('/r/s3', '/r'), false);
    assert.equal(copied('/r/src/node_modules', '/r'), false);
    assert.equal(copied('/r/src/s3/Dockerfile', '/r'), true);
    assert.equal(copied('/r/example.env', '/r'), true);
  });
});

describe('qa:images', () => {
  it('checks the four images of compose.yml, tagged with the version unless told otherwise', () => {
    assert.deepEqual(IMAGES.map((i) => i.service), ['backend', 'app', 'gateway', 's3']);
    for (const i of IMAGES) assert.match(i.marker, new RegExp(`/usr/share/action-plan/${i.service}-tests-passed$`));
    assert.match(imageArgs([]).tag, /^\d+\.\d+\.\d+$/);
    assert.equal(imageArgs(['--use-existing', '--tag=ci-42']).tag, 'ci-42');
    assert.throws(() => imageArgs(['--tag=bad tag']), /invalid tag/);
    assert.ok(FORBIDDEN.backend.includes('/app/src'));
    assert.deepEqual(Object.keys(RUN_AS), ['backend', 's3']);
  });
});
