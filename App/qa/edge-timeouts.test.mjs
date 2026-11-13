import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const config = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const edge = config('../deploy/edge/haproxy.cfg.template');
const gateway = config('../gateway/default.conf.template');

const extended = /^\s*acl long_api path -m reg (.+)$/m.exec(edge);
const gatewayFiles = /^\s*location ~ (\^\/api\/[^\n]+) \{\n([\s\S]+?)^  \}/m.exec(gateway);
const edgeRoutes = new RegExp(extended?.[1] ?? '(?!)');
const gatewayRoutes = new RegExp(gatewayFiles?.[1] ?? '(?!)');
const sendAllowance = /proxy_send_timeout \$\{GATEWAY_DOCX_TIMEOUT\}/;
const readAllowance = /proxy_read_timeout \$\{GATEWAY_DOCX_TIMEOUT\}/;
const exactGatewayRoutes = new Set([...gateway.matchAll(/^  location = (\/api\/\S+) \{\n([\s\S]*?)^  \}/gm)]
  .filter(([, , body]) => sendAllowance.test(body) && readAllowance.test(body)).map(([, path]) => path));
const edgeLong = (url) => edgeRoutes.test(url.split('?')[0]);
const gatewayLong = (url) => exactGatewayRoutes.has(url.split('?')[0]) || gatewayRoutes.test(url.split('?')[0]);

test('HAProxy and Nginx agree on the long and ordinary upstream timeouts', () => {
  assert.match(edge, /timeout server 13s/);
  assert.match(edge, /timeout client 98s/);
  assert.match(edge, /backend plan_api_long\n\s*timeout server 98s/);
  assert.match(edge, /use_backend plan_api_long if long_api\n\s*use_backend plan_api if/);
  assert.ok(gatewayFiles);
  assert.match(gatewayFiles[2], readAllowance);
  assert.match(gatewayFiles[2], sendAllowance);
  for (const path of exactGatewayRoutes) assert.ok(edgeLong(path), path);
});

for (const path of [
  '/api/auth/register', '/api/docs/assistant', '/api/docs/assistant?mode=update', '/api/plan', '/api/plan/yaml',
  '/api/plan/upload/preview', '/api/plan/upload/apply', '/api/plan/upload/preview/pages',
  '/api/steps/uid/attachments', '/api/lines/uid/attachments', '/api/attachments/object',
  '/api/attachments/object/thumb', '/api/me/profile', '/api/me/avatar',
  '/api/admin/mail/test', '/api/admin/users/42/avatar',
]) test(`extended timeouts are selected for ${path}`, () => {
  assert.equal(edgeLong(path), true);
  assert.equal(gatewayLong(path), true);
});

for (const path of [
  '/api/health', '/api/auth/login', '/api/auth/register-other', '/api/admin/mail', '/api/admin/mail/test-bad', '/api/plan/edit',
  '/api/plan/yamls', '/api/me/preferences', '/api/docs/assistant/draft', '/api/steps/uid/other',
  '/shr/example', '/assets/plan.js',
]) test(`ordinary timeouts are selected for ${path}`, () => {
  assert.equal(edgeLong(path), false);
  assert.equal(gatewayLong(path), false);
});
