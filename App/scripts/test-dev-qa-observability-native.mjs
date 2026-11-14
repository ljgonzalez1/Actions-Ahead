/** Standalone, dependency-free negative and positive tests of test/cov/browser reporting. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, cpSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { TestSummary } from '../qa/test-output-summary.mjs';
import { BrowserReport, readBrowserConsole, sanitizeConsole, pngDimensions } from '../qa/browser-observability.mjs';
import { validateFinal } from '../qa/summary-final.mjs';
const root = resolve(import.meta.dirname, '..');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFUlEQVR4nGP8//8/AwMDEwMDA4ICADkbAwP+wj6MAAAAAElFTkSuQmCC', 'base64');
const tmp = () => mkdtempSync(join(tmpdir(), 'qa-regression-'));
const put = (root, name, data) => {
  const path = join(root, name); mkdirSync(resolve(path,'..'),{recursive:true});
  writeFileSync(path, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data)); return path;
};
const parse = text => { const p = new TestSummary(); for (const byte of Buffer.from(text)) p.push(Buffer.from([byte])); return p.finish(); };
test('TAP, Node spec and Vitest counters parse even when UTF-8 chunks are single bytes', () => {
  assert.deepEqual(parse('TAP version 13\n# tests 5\n# suites 1\n# pass 3\n# fail 1\n# cancelled 0\n# skipped 1\n'),
    { format:'node', tests:5, passed:3, failed:1, skipped:1, suites:1 });
  assert.deepEqual(parse('ℹ tests 5\nℹ pass 4\nℹ fail 0\nℹ skipped 1\n'),
    { format:'node', tests:5, passed:4, failed:0, skipped:1, suites:0 });
  assert.equal(parse('\x1b[32m Tests  8 passed | 2 skipped (10)\x1b[0m\n').tests, 10);
});
test('multiple Node and Vitest summaries are aggregated, never overwritten by a later pass', () => {
  const mixed = parse('# tests 3\n# pass 2\n# fail 1\n# skipped 0\n' +
    'TAP version 13\n# tests 4\n# pass 4\n# fail 0\n# skipped 0\n' +
    ' Tests  5 passed (5)\n');
  assert.deepEqual(mixed, {format:'multiple',tests:12,passed:11,failed:1,skipped:0,suites:null});
  assert.throws(() => parse('# tests 1\n# pass 1\n' +
    '# tests 6\n# pass 4\n# fail 0\n# skipped 0\n'), /No complete/);
});
test('separate stdout/stderr fragments do not combine into phantom summaries', () => {
  const parser = new TestSummary();
  parser.push('# te', 'stdout'); parser.push('a warning without tests\n', 'stderr');
  parser.push('sts 2\n# pass 1\n', 'stdout');
  parser.push(' Tests  3 passed (3)\n', 'stderr');
  parser.push('# fail 0\n# skipped 1\n', 'stdout');
  assert.deepEqual(parser.finish(), {format:'multiple',tests:5,passed:4,failed:0,skipped:1,suites:null});
});
test('phase runner rejects an earlier failing TAP block despite a later passing block and exit 0', async () => {
  const { execPhase } = await import('../qa/exec-phase.mjs');
  const js = `console.log('# tests 2\\n# pass 1\\n# fail 1\\n# skipped 0'); console.log('# tests 3\\n# pass 3\\n# fail 0\\n# skipped 0');`;
  // Keep deliberately failing TAP fixtures out of the parent test runner's output.
  // The nested execPhase still parses and rejects the failure.
  const result = await execPhase(process.execPath, ['-e', js], { test: true, forwardOutput: false });
  assert.equal(result.code,0);
  assert.equal(result.passed,false);
  assert.equal(result.tests.tests,5);
  assert.equal(result.tests.failed,1);
});
test('test-summary fails closed on missing or contradictory totals', () => {
  assert.throws(()=>parse('noise without test summary'),/No complete/);
  assert.throws(()=>parse('# tests 5\n# pass 4\n# fail 0\n# skipped 0\n'),/No complete/);
});
test('test-summary has a bounded buffer even for a 25 MiB log line', () => {
  const p = new TestSummary(); p.push('x'.repeat(25*1024*1024));
  assert.ok(p.line.length <= 32768); p.push('\n# tests 1\n# pass 1\n');
  assert.equal(p.finish().passed,1);
});
test('private console data and URL query parameters do not reach browser reports', () => {
  const text = sanitizeConsole('GET https://example.test/plan?token=private&x=a Bearer verysecret password=hello', ['verysecret','private']);
  assert.doesNotMatch(text,/verysecret|private|hello|\?token/);
  assert.match(text, /https:\/\/example\.test\/plan/);
  const share = sanitizeConsole('Navigation to https://example.test/shr/privatesharetoken123?auth=abc; and /shr/privatesharetoken123', ['privatesharetoken123']);
  assert.doesNotMatch(share, /privatesharetoken123|auth=abc/);
  assert.match(share, /\/shr\/\[REDACTED\]/);
});
test('Chromium CI error paths print only sanitized diagnostic errors', () => {
  const source = readFileSync(join(root, 'qa/browser-e2e.mjs'), 'utf8');
  assert.match(source, /throw new Error\(diagnostic\.error\)/);
  assert.doesNotMatch(source, /\bthrow error;/);
  const failed = new BrowserReport({ origin: 'http://qa-gateway:8080', secrets: ['shared-secret-token'] });
  const diagnostic = failed.partial(Error('WebDriver GET https://qa.example/shr/shared-secret-token?auth=value failed'));
  assert.doesNotMatch(diagnostic.error, /shared-secret-token|auth=value/);
  assert.match(diagnostic.error, /\/shr\/\[REDACTED\]/);
});
test('Selenium browser logging must be measured, with a legacy fallback but no silent success', async () => {
  const calls = [];
  const primary = await readBrowserConsole(async (path, method, payload) => {
    calls.push([path, method, payload]);
    return [{ level: 'INFO', message: 'browser ready' }];
  });
  assert.equal(primary.length, 1);
  assert.deepEqual(calls.map(x => x[0]), ['/se/log']);
  assert.deepEqual(calls[0].slice(1), ['POST', { type: 'browser' }]);
  calls.length = 0;
  const fallback = await readBrowserConsole(async (path) => {
    calls.push(path);
    if (path === '/se/log') throw Error('unsupported browser log extension');
    return [];
  });
  assert.deepEqual(fallback, []);
  assert.deepEqual(calls, ['/se/log', '/log']);
  await assert.rejects(() => readBrowserConsole(async () => ({ bogus: 'not an array' })), /logging is unavailable/);
  await assert.rejects(() => readBrowserConsole(async () => { throw Error('password=do-not-log'); }),
    e => !e.message.includes('do-not-log') && /logging is unavailable/.test(e.message));
});
test('real Docker integration cannot pass merely because all Vitest cases skip outside QA', () => {
  const script = join(root, 'qa/require-isolated-infra.mjs');
  const fakeEnvironment = {
    PATH: process.env.PATH,
    QA_REAL_INFRA: 'isolated-action-plan-qa-v1', QA_DB_HOST: 'qa-db',
    QA_S3_ENDPOINT: 'http://qa-s3:7070', QA_SMTP_HOST: 'qa-smtp',
    QA_DB_PASSWORD: 'qa-local-postgres-not-production', QA_S3_ACCESS: 'qa-access-only',
    QA_S3_SECRET: 'qa-local-s3-secret-not-production',
  };
  const blocked = spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /only inside disposable/);
  const unsafe = spawnSync(process.execPath, [script], { env: { ...fakeEnvironment, DATABASE_URL: 'postgresql://production.invalid' }, encoding: 'utf8' });
  assert.equal(unsafe.status, 2);
  const allowed = spawnSync(process.execPath, [script], { env: fakeEnvironment, encoding: 'utf8' });
  assert.equal(allowed.status, 0, allowed.stderr);
});
test('PNG validation checks dimensions, chunks and CRC, not only the magic number', () => {
  assert.deepEqual(pngDimensions(PNG), { width:2,height:3,sizeBytes:PNG.length });
  const corrupt = Buffer.from(PNG); corrupt[corrupt.length-18] ^= 0x40;
  assert.throws(()=>pngDimensions(corrupt),/CRC mismatch/);
  assert.throws(()=>pngDimensions(PNG.subarray(0,30)),/PNG/);
});
test('Chromium report counts functions only once across repeated views', () => {
  const dir = tmp();
  try {
    const report = new BrowserReport({origin:'http://qa-gateway:8080',secrets:['secretz'],root:dir});
    for (const [i,name] of ['login','desktop','mobile','offline','shared'].entries()) {
      report.addCoverage([{url:'http://qa-gateway:8080/assets/main.js',functions:[
        {ranges:[{startOffset:1,endOffset:10,count:i===0?0:1}]},
        {ranges:[{startOffset:12,endOffset:20,count:0}]},
      ]}]);
      report.record(name,{loadMs:2,navigationStartMs:i===3?222:111,resourceCount:5+i,resourceTransferBytes:50+10*i,documentUrl:'http://qa-gateway:8080/?secret=z'},10);
      report.screenshot(name,PNG.toString('base64'));
    }
    report.addConsole([{level:'SEVERE',message:'GET http://qa-gateway:8080/?token=secretz'}]);
    assert.equal(report.finish().coverage.total,2);
    assert.equal(report.finish().coverage.executed,1);
    assert.equal(report.finish().coverage.pct,50);
    assert.equal(report.consoleCounts.total,1);
    assert.throws(()=>report.screenshot('unknown', PNG.toString('base64')), /Unknown/);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('failure screenshot and console diagnostic never overwrite a valid view capture', () => {
  const dir = tmp();
  try {
    const report = new BrowserReport({ origin: 'http://qa-gateway:8080', root: dir });
    report.screenshot('login', PNG.toString('base64'));
    const original = readFileSync(join(dir, 'login.png'));
    const failed = report.failureScreenshot(PNG.toString('base64'));
    assert.deepEqual(failed, { file: 'browser/failure.png', width: 2, height: 3, sizeBytes: PNG.length });
    assert.equal(report.shots.length, 1);
    assert.deepEqual(readFileSync(join(dir, 'login.png')), original);
    assert.deepEqual(readFileSync(join(dir, 'failure.png')), PNG);
    assert.throws(() => report.failureScreenshot('not-a-png'), /PNG/);
    assert.deepEqual(readFileSync(join(dir, 'login.png')), original);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('Chromium resource deltas reset on navigation and reject nonmonotonic or missing counters', () => {
  const report = new BrowserReport({origin:'http://qa-gateway:8080'});
  const data = (navigationStartMs, resourceCount, resourceTransferBytes) => ({
    navigationStartMs, resourceCount, resourceTransferBytes, loadMs: 25, documentUrl: 'http://qa-gateway:8080/',
  });
  report.record('login', data(100, 5, 200), 12);
  report.record('desktop', data(100, 7, 260), 8);
  report.record('mobile', data(100, 7, 260), 6);
  report.record('offline', data(500, 4, 120), 40);
  assert.equal(report.views[0].newResourceCount, 5);
  assert.equal(report.views[1].newResourceCount, 2);
  assert.equal(report.views[1].newResourceTransferBytes, 60);
  assert.equal(report.views[2].newResourceTransferBytes, 0);
  assert.equal(report.views[3].newResourceCount, 4);
  assert.throws(() => report.record('shared', data(500, 3, 121), 2), /Nonmonotonic/);
  assert.throws(() => report.record('shared', {loadMs: 2, resourceCount: 4}, 2), /Invalid navigation/);
});
test('browser evidence refuses missing screenshots and unhandled exceptions', () => {
  const report = new BrowserReport({origin:'http://qa-gateway:8080'});
  report.addConsole([{level:'SEVERE',message:'Uncaught TypeError: unexpected'}]);
  assert.equal(report.unhandled,1);
  assert.throws(()=>report.finish(), /Incomplete/);
});
function fixture(path) {
  const dirs = ['shared/config','shared/core','shared/i18n','api','web'];
  const testNames = [
    'test:dev:acceptance','test:dev:docker:contracts','test:dev:smtp','test:dev:avatar','test:dev:metrics',
    'test:dev:domain','test:dev:groups','test:dev:editor','test:dev:backup',...['config','core','i18n','api','web'].map(x=>`test:dev:${x}`),
  ];
  const testStats = {tests:1,passed:1,failed:0,skipped:0};
  const metrics = Object.fromEntries(['lines','functions','statements','branches'].map(x=>[x,{total:10,covered:8,pct:80}]));
  put(path,'dev-tests-summary.json',{status:'passed',suites:testNames.map(name=>({name,passed:true,tests:{...testStats}})),
    totals:{tests:14,passed:14,failed:0,skipped:0},checks:[{name:'check:docs',passed:true}]});
  put(path,'coverage-summary.json',{status:'passed',workspaces:Object.fromEntries(dirs.map(x=>[x,metrics])),
    total:Object.fromEntries(Object.entries(metrics).map(([k,v])=>[k,{total:50,covered:40,pct:80}]))});
  put(path,'coverage-evidence.json',{
    thresholds:Object.fromEntries(dirs.map(x=>[x,{lines:60,functions:60,branches:60}])),
    workspaces:Object.fromEntries(dirs.map(x=>[x,{total:metrics,below:[]}]))
  });
  const shots=['login','desktop','mobile','offline','shared'].map(name=>{
    put(path,`browser/${name}.png`,PNG);return {name,file:`browser/${name}.png`,width:2,height:3,sizeBytes:PNG.length};
  });
  put(path,'coverage-browser.json',{status:'passed',views:shots.map((x,i)=>({name:x.name,loadMs:2,viewReadyMs:4,navigationStartMs:i<3?100:200,resourceCount:i<3?5+i:2+i-3,newResourceCount:i===0?5:i===3?2:1,resourceTransferBytes:i<3?100+i*10:30+(i-3)*10,newResourceTransferBytes:i===0?100:i===3?30:10})),screenshots:shots,
    coverage:{total:20,executed:10,pct:50},console:{counts:{severe:0,warning:0,info:0,other:0,total:0},recent:[],unhandledExceptions:0}});
  const phases = ['typecheck','test:dev','coverage:dev','coverage:evidence','build:web','docker:integration','docker:browser'].map(name=>({
    name,passed:true,...(name.startsWith('docker:')?{tests:{...testStats}}:{})
  }));
  put(path,'qa-dev-phase-summary.json',{status:'passed',phases});
  return dirs;
}
test('final report combines all 16 test-run summaries without double-counting', () => {
  const dir=tmp();try{fixture(dir);const r=validateFinal(dir);assert.equal(r.total.tests,16);assert.equal(r.total.passed,16);assert.equal(r.coverage.source.total.lines.pct,80);}finally{rmSync(dir,{recursive:true,force:true});}
});
test('final report rejects an omitted suite, a fake weighted total, missing screenshots and failed integration', () => {
  const dir=tmp();try{
    fixture(dir);
    let path=join(dir,'dev-tests-summary.json'), data=JSON.parse(readFileSync(path));
    data.suites.pop();writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/missing/);
    fixture(dir);path=join(dir,'coverage-summary.json');data=JSON.parse(readFileSync(path));data.total.lines.pct=90;writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/weighted/);
    fixture(dir);writeFileSync(join(dir,'browser/login.png'),PNG.subarray(0,20));assert.throws(()=>validateFinal(dir),/PNG/);
    fixture(dir);path=join(dir,'qa-dev-phase-summary.json');data=JSON.parse(readFileSync(path));data.phases.at(-1).tests.failed=1;writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/contradictory/);
    fixture(dir);path=join(dir,'dev-tests-summary.json');data=JSON.parse(readFileSync(path));data.suites[0].tests={tests:1,passed:0,failed:0,skipped:1};writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/missing/);
    fixture(dir);path=join(dir,'coverage-browser.json');data=JSON.parse(readFileSync(path));delete data.console.counts;writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/console evidence/);
    fixture(dir);path=join(dir,'coverage-browser.json');data=JSON.parse(readFileSync(path));data.console.counts.severe=2;writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/console evidence/);
    fixture(dir);path=join(dir,'coverage-browser.json');data=JSON.parse(readFileSync(path));data.coverage.pct=99;writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/coverage/);
    fixture(dir);path=join(dir,'coverage-browser.json');data=JSON.parse(readFileSync(path));data.views[1].newResourceCount=99;writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/incremental browser/);
    fixture(dir);path=join(dir,'coverage-summary.json');data=JSON.parse(readFileSync(path));data.workspaces.api.lines.pct=95;writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/inconsistent api lines/);
    fixture(dir);path=join(dir,'coverage-evidence.json');data=JSON.parse(readFileSync(path));data.workspaces.web.total.lines.covered=9;writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/inconsistent web lines/);
    fixture(dir);path=join(dir,'coverage-evidence.json');data=JSON.parse(readFileSync(path));data.workspaces.api.below=['branches'];writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/failing coverage-evidence/);
    fixture(dir);path=join(dir,'coverage-evidence.json');data=JSON.parse(readFileSync(path));data.thresholds.api.lines=90;writeFileSync(path,JSON.stringify(data));assert.throws(()=>validateFinal(dir),/Unmet coverage floor/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('weighted workspace coverage is not an unweighted average and missing workspaces fail', () => {
  const dir=tmp();try{
    for(const [i,ws] of ['shared/config','shared/core','shared/i18n','api','web'].entries()) {
      const total=i===0?1000:10, covered=i===0?100:10;
      put(dir,`${ws}/coverage/coverage-summary.json`,{total:Object.fromEntries(['lines','statements','branches','functions'].map(k=>[k,{total,covered,pct:covered/total*100}]))});
    }
    const cmd=()=>spawnSync(process.execPath,[join(root,'qa/coverage-summary.mjs')],{cwd:dir,encoding:'utf8'});
    let r=cmd();assert.equal(r.status,0,r.stderr);
    const output=JSON.parse(readFileSync(join(dir,'reports/coverage-summary.json')));
    assert.equal(output.total.lines.covered,140);
    assert.equal(output.total.lines.total,1040);
    assert.equal(output.total.lines.pct,13.46);
    rmSync(join(dir,'api/coverage/coverage-summary.json'));
    r=cmd();assert.notEqual(r.status,0);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('dev tests runner collects 14 individual suites and aborts when a suite returns no summary', () => {
  const dir=tmp();try{
    const bin=join(dir,'npm');put(dir,'npm',`#!/bin/sh\nprintf '%s\\n' '# tests 2' '# pass 1' '# fail 0' '# skipped 1'`);
    chmodSync(bin,0o755);
    const proc=(cwd=dir)=>spawnSync(process.execPath,[join(root,'qa/dev-tests.mjs')],{cwd,encoding:'utf8',env:{...process.env,PATH:`${dir}:${process.env.PATH}`}});
    let r=proc();assert.equal(r.status,0,r.stderr);
    const result=JSON.parse(readFileSync(join(dir,'reports/dev-tests-summary.json')));
    assert.equal(result.suites.length,14);assert.equal(result.totals.tests,28);
    put(dir,'npm',`#!/bin/sh\necho 'no tests'`);chmodSync(bin,0o755);
    r=proc();assert.notEqual(r.status,0);assert.match(r.stdout,/failed/);
    put(dir,'npm',`#!/bin/sh\nprintf '%s\\n' '# tests 2' '# pass 0' '# fail 0' '# skipped 2'`);chmodSync(bin,0o755);
    r=proc();assert.notEqual(r.status,0);assert.match(JSON.parse(readFileSync(join(dir,'reports/dev-tests-summary.json'))).error,/All 2 tests were skipped/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('dev QA phase runner refuses a fake success with missing or failed evidence', () => {
  const dir=tmp();
  try {
    const bin=join(dir,'npm');
    put(dir,'npm',`#!/bin/sh\necho '# tests 1'\necho '# pass 1'`);chmodSync(bin,0o755);
    const run=()=>spawnSync(process.execPath,[join(root,'qa/dev-phases.mjs')],{cwd:dir,encoding:'utf8',env:{...process.env,PATH:`${dir}:${process.env.PATH}`}});
    let r=run();assert.notEqual(r.status,0);
    const missing=JSON.parse(readFileSync(join(dir,'reports/qa-dev-phase-summary.json')));
    assert.match(missing.error,/Invalid reports\/dev-tests-summary.json/);
    assert.equal(missing.status,'failed');
    fixture(join(dir,'reports'));
    r=run();assert.equal(r.status,0,r.stderr);
    assert.match(r.stdout,/TOTAL QA/);
    assert.equal(JSON.parse(readFileSync(join(dir,'reports/qa-dev-phase-summary.json'))).status,'passed');
    put(dir,'npm',`#!/bin/sh\ncase "$*" in *typecheck*) exit 29;; esac\necho '# tests 1'\necho '# pass 1'`);chmodSync(bin,0o755);
    r=run();assert.notEqual(r.status,0);
    const summary=JSON.parse(readFileSync(join(dir,'reports/qa-dev-phase-summary.json')));
    assert.equal(summary.phases.length,1);
    assert.equal(summary.phases[0].passed,false);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
test('all native test files are registered in a dev suite and the production gate reuses them', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'))).scripts;
  const registered = new Set(['test:dev:acceptance', 'test:dev:docker:contracts'].flatMap(name =>
    scripts[name].match(/test-[a-z-]+-native\.mjs/g) ?? []));
  const excluded = new Set(['test-editor-draft-native.mjs', 'test-editor-mode-native.mjs', 'test-editor-native.mjs', 'test-smtp-native.mjs', 'test-avatar-native.mjs', 'test-metrics-native.mjs', 'test-domain-matrix-native.mjs', 'test-groups-native.mjs']);
  const unknown = readdirSync(join(root, 'scripts')).filter(x=>/^test-[a-z-]+-native\.mjs$/.test(x)).filter(x=>!excluded.has(x)&&!registered.has(x));
  assert.deepEqual(unknown, [], `Unregistered native test scripts: ${unknown}`);
});
