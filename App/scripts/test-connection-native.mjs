import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withinReplayWindow, OFFLINE_REPLAY_LIMIT_MS } from '../shared/core/src/offline.ts';
import { kanbanDeviceKey, parseKanbanView } from '../web/src/views/board/kanbanDevice.ts';

test('offline replay allows exactly six hours but rejects the next millisecond', () => {
  const at = 1_800_000_000_000;
  assert.equal(OFFLINE_REPLAY_LIMIT_MS, 21_600_000);
  assert.equal(withinReplayWindow(at, at + OFFLINE_REPLAY_LIMIT_MS), true);
  assert.equal(withinReplayWindow(at, at + OFFLINE_REPLAY_LIMIT_MS + 1), false);
  assert.equal(withinReplayWindow(at, at - 1), false);
});
test('offline timestamps must be safe and ordered', () => {
  for (const a of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.equal(withinReplayWindow(a, Date.now()), false);
});
test('Kanban presentation stays scoped to the account, plan and active tab', () => {
  assert.notEqual(kanbanDeviceKey('alice', 'plan', null), kanbanDeviceKey('bob', 'plan', null));
  assert.notEqual(kanbanDeviceKey('alice', 'plan', 'work'), kanbanDeviceKey('alice', 'plan', 'life'));
  assert.notEqual(kanbanDeviceKey('alice', 'plan-a', null), kanbanDeviceKey('alice', 'plan-b', null));
});
test('Kanban persisted display state validates count, filter and corrupted storage', () => {
  assert.equal(parseKanbanView(null).filter, 'all');
  assert.deepEqual(parseKanbanView('not JSON').pages, { todo: 1, doing: 1, done: 1 });
  assert.deepEqual(parseKanbanView(JSON.stringify({ filter: 'done', pages: { todo: 3, doing: 2, done: 10 } })), { filter: 'done', pages: { todo: 3, doing: 2, done: 10 } });
  assert.equal(parseKanbanView(JSON.stringify({ filter: 'DROP DATABASE', pages: { todo: -99 } })).filter, 'all');
});
test('gateway preserves explicitly requested port, rejects an overlarge raw HTTP body', () => {
  const text = readFileSync(new URL('../gateway/default.conf.template', import.meta.url), 'utf8');
  assert.match(text, /map \$http_host \$forward_host/);
  assert.match(text, /proxy_set_header Host \$forward_host;/);
  assert.match(text, /proxy_set_header X-Forwarded-Host \$forward_host;/);
  assert.doesNotMatch(text, /\$is_request_port|\$request_port/);
  assert.match(text, /client_max_body_size \$\{GATEWAY_BODY_MAX\}/);
});
