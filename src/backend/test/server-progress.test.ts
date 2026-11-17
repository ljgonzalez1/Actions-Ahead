import type { EditResponse, IntentResponse, PlanResponse, TransitionAuditResponse, TransitionCommitResponse, TransitionPreviewResponse, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ANA, codeOf, profile, startApp, uid, type Client, type TestApp } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * Server area · progress persistence and atomic rules: the fields of NodeRecord in PostgreSQL
 * (REQ_DOING_MODEL, REQ_DECISION_*, REQ_PARTIAL_MODEL, REQ_MONEY_MODEL, REQ_RECURRENCE_COMPLETION),
 * forced states with their audit (REQ_FORCE_STATE), XOR occupancy (REQ_BLOCKING_EVAL), timers
 * completed by the server (REQ_TIMERS_AUTO, REQ_TIMERS_FORCE) and the identity projection by uid
 * (REQ_UID_DB).
 */

let t: TestApp;
let ana: Client;
/** The clock of the timer jobs (the plan itself uses the real one) */
let clock = Date.now();
beforeAll(async () => {
  t = await startApp({}, undefined, { now: () => clock });
  ana = await t.login(ANA);
});
afterAll(async () => t.close());
beforeEach(() => {
  clock = Date.now();
});

const day = (offsetDays: number): string => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const U = {
  plan: uid('planprogreso'),
  line: uid('linepaperwork'),
  other: uid('lineother'),
  sol: uid('steprequest'),
  esp: uid('stepwait'),
  fin: uid('stepend'),
  ven: uid('stepexpired'),
  xtra: uid('stepextra'),
  suc: uid('stepsuccessor'),
  mil: uid('steparchive'),
  pap: uid('steppapers'),
  tea: uid('steptheatre'),
  coro: uid('stepchoir'),
  lib: uid('stepbooks'),
  pago: uid('steppayment'),
  cam: uid('stepwalk'),
};

const yaml = (extra = '') => `format: ${FORMAT_VERSION}
plan:
  uid: "${U.plan}"
  title: Progress plan
  start: "${day(-30)}"
lines:
  - uid: "${U.line}"
    id: TRA
    name: Paperwork
    steps:
      - { uid: "${U.sol}", id: SUN, title: Send the application }
      - { uid: "${U.esp}", id: ESP, type: wait, title: Wait for the answer, requires: SUN, auto_complete: "${day(-2)} 05:00" }
      - { uid: "${U.fin}", id: FINISH, title: Collect the document, requires: ESP }
      - { uid: "${U.ven}", id: VEN, title: Pay the fee, deadline: "${day(-3)}" }
      - { uid: "${U.xtra}", id: XTRA, title: Gather the papers }
      - { uid: "${U.suc}", id: SUC, title: Hand in the folder, requires: VEN and XTRA }
      - { uid: "${U.mil}", id: THOUSAND, title: Archive the copy, requires: XTRA }
      - { uid: "${U.pap}", id: PAP, title: Sort the papers }
  - uid: "${U.other}"
    id: SAL
    name: Room
    steps:
      - { uid: "${U.tea}", id: TEA, title: Theatre rehearsal, exclusive: ROOM }
      - { uid: "${U.coro}", id: CHOIR, title: Choir rehearsal, exclusive: ROOM }
      - { uid: "${U.lib}", id: LIB, title: Gather books, quantity: { unit: libros, required: 12 } }
      - uid: "${U.pago}"
        id: PAYMENT
        title: Pay the tuition
        money: { currency: CLP, amount: "600000", mode: funds }
      - uid: "${U.cam}"
        id: CAM
        title: Walk 30 minutes
        recurrence: { every: 1 d, from: "${day(-6)} 07:00", until: "${day(20)}", goal: { successes: 5, period: 1 w } }
${extra}`;

async function upload(text: string, intent: 'replace' | 'modify' = 'replace') {
  const p = await ana.ok<UploadPreviewResponse>(ana.post('/api/plan/upload/preview', { files: [{ name: 'tasks.yaml', text }], intent }));
  return ana.ok<{ rev: number }>(ana.post('/api/plan/upload/apply', { token: p.token, confirmations: ['replace-plan', 'lose-content'] }));
}
const plan = () => ana.ok<PlanResponse>(ana.get('/api/plan'));
const intent = async (body: Record<string, unknown>) => {
  const p = await plan();
  const nodeId = String(body['nodeId']);
  return ana.post('/api/state/intent', { intent: body, version: p.nodes[nodeId]?.version ?? 0 });
};

beforeAll(async () => {
  await upload(yaml());
});

describe('REQ_UID_DB · the identity projection follows every write', () => {
  it('has one row per element by uid (plan, lines, steps), unique per account', async () => {
    const userId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
    const rows = await t.db.kysely.selectFrom('plan_elements').select(['uid', 'kind', 'element_key']).where('user_id', '=', userId).execute();
    const byUid = new Map(rows.map((r) => [r.uid, r]));
    expect(byUid.get(U.plan)?.kind).toBe('plan');
    expect(byUid.get(U.line)).toMatchObject({ kind: 'line', element_key: 'TRA' });
    expect(byUid.get(U.sol)).toMatchObject({ kind: 'step', element_key: 'SUN' });
    expect(rows.filter((r) => r.kind === 'step')).toHaveLength(13);
    // A duplicate identity is refused by the database itself (the last line of defence)
    await expect(t.db.kysely.insertInto('plan_elements').values({ user_id: userId, uid: U.sol, kind: 'step', element_key: 'OTHER', parent_uid: null }).execute()).rejects.toThrow(/duplicate key/);
    await expect(t.db.kysely.insertInto('plan_elements').values({ user_id: userId, uid: uid('newone'), kind: 'step', element_key: 'SUN', parent_uid: null }).execute()).rejects.toThrow(/duplicate key/);
  });

  it('a rename and a move keep the uid, and with it the progress', async () => {
    await ana.ok(intent({ type: 'check', nodeId: U.pap }));
    const before = await plan();
    const r = await ana.ok<EditResponse>(
      ana.post('/api/plan/edit', {
        rev: before.rev,
        ops: [
          { op: 'step.update', uid: U.pap, set: { id: 'ORDER', title: 'Sort all the papers' } },
          { op: 'step.move', uid: U.pap, line: U.other },
        ],
      }),
    );
    expect(r.rev).toBe(before.rev + 1);
    const after = await plan();
    expect(after.nodes[U.pap]?.checked).toBe(true);
    const userId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
    const row = await t.db.kysely.selectFrom('plan_elements').selectAll().where('user_id', '=', userId).where('uid', '=', U.pap).executeTakeFirst();
    expect(row).toMatchObject({ element_key: 'ORDER', parent_uid: U.other });
    // Re-importing the same file keeps the uids (back to the original key and line)
    await upload(yaml(), 'modify');
    expect((await plan()).nodes[U.pap]?.checked).toBe(true);
    const back = await t.db.kysely.selectFrom('plan_elements').selectAll().where('user_id', '=', userId).where('uid', '=', U.pap).executeTakeFirst();
    expect(back).toMatchObject({ element_key: 'PAP', parent_uid: U.line });
  });

  it('a deleted step takes its dependent rows with it (no orphan survives the commit)', async () => {
    const before = await plan();
    await ana.ok(ana.post('/api/plan/edit', { rev: before.rev, ops: [{ op: 'step.create', line: U.line, step: { id: 'TEMP', title: 'Temporary' } }] }));
    const p = await plan();
    const temp = p.document.lines.flatMap((l) => l.steps).find((s) => s.id === 'TEMP');
    expect(temp).toBeDefined();
    const tempUid = String(temp?.uid);
    await ana.ok(intent({ type: 'start', nodeId: tempUid }));
    const userId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
    expect(await t.db.kysely.selectFrom('node_state').select('node_uid').where('user_id', '=', userId).where('node_uid', '=', tempUid).executeTakeFirst()).toBeDefined();
    const q = await plan();
    await ana.ok(ana.post('/api/plan/edit', { rev: q.rev, ops: [{ op: 'step.delete', uid: tempUid }] }));
    for (const table of ['node_state', 'plan_elements', 'search_docs'] as const) {
      const col = table === 'plan_elements' ? 'uid' : 'node_uid';
      expect(await t.db.kysely.selectFrom(table).select(col).where('user_id', '=', userId).where(col, '=', tempUid).executeTakeFirst()).toBeUndefined();
    }
  });
});

describe('progress fields are persisted (REQ_DOING_MODEL and the other records)', () => {
  it('doing, contributions, money and occurrences survive a reload; occurrences are one row each', async () => {
    await ana.ok(intent({ type: 'start', nodeId: U.sol }));
    await ana.ok(intent({ type: 'contribute', nodeId: U.lib, contribution: { id: 'octubre', amount: 4 } }));
    await ana.ok(intent({ type: 'money', nodeId: U.pago, entry: { id: 'cuenta', kind: 'available', amountMinor: 450000, currency: 'CLP' } }));
    const key = `${day(-1)}T07:00`;
    await ana.ok(intent({ type: 'occurrence', nodeId: U.cam, key, status: 'done' }));
    await ana.ok(intent({ type: 'occurrence', nodeId: U.cam, key, status: 'done' }));
    const p = await plan();
    expect(p.nodes[U.sol]).toMatchObject({ phase: 'doing' });
    expect(p.nodes[U.sol]?.startedAt).toBeTruthy();
    expect(p.nodes[U.lib]?.contributions).toEqual([expect.objectContaining({ id: 'octubre', amount: 4 })]);
    expect(p.nodes[U.pago]?.money).toEqual([expect.objectContaining({ id: 'cuenta', kind: 'available', amountMinor: 450000 })]);
    expect(p.nodes[U.cam]?.occurrences?.[key]?.status).toBe('done');
    const userId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
    const occ = await t.db.kysely.selectFrom('occurrence_results').selectAll().where('user_id', '=', userId).where('node_uid', '=', U.cam).execute();
    expect(occ).toHaveLength(1);
    // The same progress read by another client (a new session) is the same
    t.deps.plans.forget(userId);
    const other = await t.login(ANA);
    expect((await other.ok<PlanResponse>(other.get('/api/plan'))).nodes[U.sol]?.phase).toBe('doing');
    await ana.ok(intent({ type: 'pause', nodeId: U.sol }));
  });

  it('a reservation never takes money another reservation already holds (REQ_MONEY_MODEL)', async () => {
    await ana.ok(intent({ type: 'money', nodeId: U.pago, entry: { id: 'arriendo', kind: 'reserved', amountMinor: 300000, currency: 'CLP' } }));
    const r = await intent({ type: 'money', nodeId: U.pago, entry: { id: 'viaje', kind: 'reserved', amountMinor: 200000, currency: 'CLP' } });
    expect(r.statusCode).toBe(409);
    expect(codeOf(r)).toBe('money-insufficient');
    expect((await plan()).nodes[U.pago]?.money?.map((e) => e.id)).toEqual(['cuenta', 'arriendo']);
    await ana.ok(intent({ type: 'money', nodeId: U.pago, entry: { id: 'viaje', kind: 'reserved', amountMinor: 150000, currency: 'CLP' } }));
  });

  it(`a file that declares ${FORMAT_VERSION} progress applies it with the same merge as the core`, async () => {
    const p = await plan();
    const text = yaml().replace(`{ uid: "${U.coro}", id: CHOIR, title: Choir rehearsal, exclusive: ROOM }`, `{ uid: "${U.coro}", id: CHOIR, title: Choir rehearsal, exclusive: ROOM, state: cancelled }`);
    await upload(text, 'modify');
    const q = await plan();
    expect(q.nodes[U.coro]?.phase).toBe('cancelled');
    expect(q.nodes[U.coro]?.phaseAt).toBeTruthy();
    expect(q.rev).toBe(p.rev + 1);
    await ana.ok(intent({ type: 'uncancel', nodeId: U.coro }));
  });
});

describe('REQ_BLOCKING_EVAL · one occupant per XOR group, atomic in the database', () => {
  it('the first to start takes the group; the second waits; releasing frees it', async () => {
    const userId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
    const occupant = async () => (await t.db.kysely.selectFrom('xor_occupancy').select(['occupant_uid']).where('user_id', '=', userId).where('group_key', '=', 'ROOM').executeTakeFirst())?.occupant_uid ?? null;
    await ana.ok(intent({ type: 'start', nodeId: U.tea }));
    expect(await occupant()).toBe(U.tea);
    const second = await ana.ok<IntentResponse>(intent({ type: 'start', nodeId: U.coro }));
    expect(second.records[U.coro]).toBeUndefined();
    expect((await plan()).nodes[U.coro]?.phase ?? null).not.toBe('doing');
    // Even a write that skipped the engine cannot make a second occupant: the row refuses it
    await expect(
      t.db.kysely.transaction().execute(async (trx) => {
        const ctx = await t.deps.plans.progressContext(trx, userId);
        await t.deps.plans.writeRecords(trx, userId, ctx.plan, ctx.states, ctx.byKey, [{ nodeId: 'CHOIR', action: 'start', patch: { phase: 'doing' } }], new Date(), null);
      }),
    ).rejects.toMatchObject({ code: 'exclusive-occupied' });
    await ana.ok(intent({ type: 'pause', nodeId: U.tea }));
    expect(await occupant()).toBeNull();
    await ana.ok(intent({ type: 'start', nodeId: U.coro }));
    expect(await occupant()).toBe(U.coro);
    await ana.ok(intent({ type: 'check', nodeId: U.coro }));
    expect(await occupant()).toBeNull();
  });

  it('two sessions starting both members at once leave at most one occupant', async () => {
    const other = await t.login(ANA);
    const p = await plan();
    const v = (u: string) => p.nodes[u]?.version ?? 0;
    const [a, b] = await Promise.all([
      ana.post('/api/state/intent', { intent: { type: 'uncheck', nodeId: U.coro }, version: v(U.coro) }),
      other.post('/api/state/intent', { intent: { type: 'start', nodeId: U.tea }, version: v(U.tea) }),
    ]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const [c, d] = await Promise.all([ana.ok(intent({ type: 'start', nodeId: U.coro })), other.ok(intent({ type: 'start', nodeId: U.tea }))]);
    void c;
    void d;
    const userId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
    const rows = await t.db.kysely.selectFrom('xor_occupancy').selectAll().where('user_id', '=', userId).execute();
    expect(rows).toHaveLength(1);
    const q = await plan();
    expect([q.nodes[U.tea]?.phase, q.nodes[U.coro]?.phase].filter((x) => x === 'doing')).toHaveLength(1);
    await ana.ok(intent({ type: 'pause', nodeId: rows[0]?.occupant_uid ?? U.tea }));
  });
});

describe('REQ_FORCE_STATE · preview, commit re-checked on the current revision, audit', () => {
  it('an unmet requirement is never forced (resolved at its origin)', async () => {
    const pre = await ana.ok<TransitionPreviewResponse>(ana.post('/api/state/transition/preview', { nodeId: U.fin, to: 'done' }));
    expect(pre.preview.forbidden).toContain('requirements');
    expect(pre.preview.explanation).not.toBeNull();
    const r = await ana.post('/api/state/transition', { nodeId: U.fin, to: 'done', confirmed: [], digest: pre.preview.digest });
    expect(r.statusCode).toBe(409);
    expect(codeOf(r)).toBe('transition-forbidden');
    expect((await plan()).nodes[U.fin]?.checked ?? false).toBe(false);
  });

  it('an overdue step needs its exception confirmed; a change in between asks to confirm again', async () => {
    const pre = await ana.ok<TransitionPreviewResponse>(ana.post('/api/state/transition/preview', { nodeId: U.ven, to: 'done', reason: 'Paid at the counter' }));
    expect(pre.preview.exceptionsNeeded).toEqual(['deadline']);
    // Without the confirmation: nothing changes
    const none = await ana.post('/api/state/transition', { nodeId: U.ven, to: 'done', confirmed: [], digest: pre.preview.digest });
    expect(codeOf(none)).toBe('transition-reconfirm');
    // Another change between the preview and the commit (the successor's other requirement): new effects, new digest
    expect(pre.preview.effects.nowAvailable).not.toContain(U.suc);
    const other = await ana.ok<IntentResponse>(intent({ type: 'check', nodeId: U.xtra }));
    expect(other.records[U.xtra]?.checked).toBe(true);
    const stale = await ana.post('/api/state/transition', { nodeId: U.ven, to: 'done', confirmed: ['deadline'], digest: pre.preview.digest });
    expect(stale.statusCode).toBe(409);
    expect(codeOf(stale)).toBe('transition-reconfirm');
    const fresh = await ana.ok<TransitionPreviewResponse>(ana.post('/api/state/transition/preview', { nodeId: U.ven, to: 'done' }));
    expect(fresh.preview.effects.nowAvailable).toContain(U.suc);
    const ok = await ana.ok<TransitionCommitResponse>(ana.post('/api/state/transition', { nodeId: U.ven, to: 'done', confirmed: ['deadline'], digest: fresh.preview.digest, reason: 'Paid at the counter', version: fresh.version }));
    expect(ok.records[U.ven]?.checked).toBe(true);
    expect(ok.records[U.ven]?.exception?.rules).toEqual(['deadline']);
    expect(ok.audit).toMatchObject({ actor: ANA.username, from: 'pending', to: 'done', rules: ['deadline'], reason: 'Paid at the counter', kind: 'transition' });
    const audit = await ana.ok<TransitionAuditResponse>(ana.get(`/api/state/${U.ven}/audit`));
    expect(audit.entries[0]?.id).toBe(ok.audit.id);
    expect((await plan()).nodes[U.ven]?.exception?.reason).toBe('Paid at the counter');
  });

  it('validates what arrives (unknown state, both or neither of to/timer, a bad digest)', async () => {
    for (const body of [{ nodeId: U.ven, to: 'finished' }, { nodeId: U.ven }, { nodeId: U.ven, to: 'done', timer: 'cancel' }, { nodeId: 'corto', to: 'done' }]) {
      const r = await ana.post('/api/state/transition/preview', body);
      expect(r.statusCode).toBe(400);
    }
    expect((await ana.post('/api/state/transition', { nodeId: U.ven, to: 'done', confirmed: [], digest: 'a b' })).statusCode).toBe(400);
  });
});

describe('REQ_TIMERS_AUTO · one durable job per cycle, completed by the server once', () => {
  const userIdOf = async () => (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
  const job = async () => (await t.db.kysely.selectFrom('timer_jobs').selectAll().where('user_id', '=', await userIdOf()).where('node_uid', '=', U.esp).orderBy('updated_at', 'desc').executeTakeFirst()) ?? null;

  it('a wait whose requirement is not met has no pending job; meeting it schedules one', async () => {
    expect((await job())?.status ?? 'none').not.toBe('pending');
    await ana.ok(intent({ type: 'check', nodeId: U.sol }));
    const j = await job();
    expect(j).toMatchObject({ status: 'pending', source: 'auto_complete', job_key: `${U.esp}:0` });
  });

  it('two replicas sweeping at once complete it exactly once, never before its requirement', async () => {
    clock = Date.now() + 1000;
    const solDone = (await plan()).nodes[U.sol]?.doneAt ?? '';
    await Promise.all([t.deps.timers.runDue(), t.deps.timers.runDue()]);
    const userId = await userIdOf();
    const completions = await t.db.kysely.selectFrom('state_audit').select('id').where('user_id', '=', userId).where('node_uid', '=', U.esp).where('kind', '=', 'timer').execute();
    expect(completions).toHaveLength(1);
    const p = await plan();
    expect(p.nodes[U.esp]?.checked).toBe(true);
    // Its time had passed when the requirement was met: completed at the moment it became ready
    expect(Date.parse(p.nodes[U.esp]?.doneAt ?? '')).toBeGreaterThanOrEqual(Date.parse(solDone));
    expect((await job())?.status).toBe('done');
    await t.deps.timers.runDue();
    expect(await t.db.kysely.selectFrom('state_audit').select('id').where('user_id', '=', userId).where('node_uid', '=', U.esp).where('kind', '=', 'timer').execute()).toHaveLength(1);
    const audit = await ana.ok<TransitionAuditResponse>(ana.get(`/api/state/${U.esp}/audit`));
    expect(audit.entries[0]).toMatchObject({ kind: 'timer', actor: 'system', to: 'done' });
  });

  it('a crash during the processing leaves the job pending; the next sweep completes it', async () => {
    // A future timer: cancel the completion, then let the job run with a failing write
    await ana.ok(intent({ type: 'uncheck', nodeId: U.esp }));
    await ana.ok(intent({ type: 'uncheck', nodeId: U.sol }));
    await ana.ok(intent({ type: 'check', nodeId: U.sol }));
    expect((await job())?.status).toBe('pending');
    let failOnce = true;
    t.deps.plans.addWriteHook(async (ctx) => {
      if (ctx.reason === 'timer' && failOnce) {
        failOnce = false;
        throw new Error('simulated crash before the commit');
      }
    });
    // The wait is due from the moment its requirement was met (its own time had passed): a moment later
    clock = Date.now() + 1000;
    const first = await t.deps.timers.runDue();
    expect(first.failed).toBeGreaterThanOrEqual(1);
    expect((await plan()).nodes[U.esp]?.checked ?? false).toBe(false);
    expect((await job())).toMatchObject({ status: 'pending', attempts: 1 });
    await t.deps.timers.runDue();
    expect((await plan()).nodes[U.esp]?.checked).toBe(true);
    expect((await job())?.status).toBe('done');
  });

  it('REQ_TIMERS_FORCE: a cancelled timer keeps its result when its time comes', async () => {
    await ana.ok(intent({ type: 'uncheck', nodeId: U.esp }));
    const pre = await ana.ok<TransitionPreviewResponse>(ana.post('/api/state/transition/preview', { nodeId: U.esp, timer: 'cancel' }));
    await ana.ok(ana.post('/api/state/transition', { nodeId: U.esp, timer: 'cancel', confirmed: pre.preview.exceptionsNeeded, digest: pre.preview.digest }));
    expect((await job())?.status).not.toBe('pending');
    await t.deps.timers.runDue();
    const p = await plan();
    expect(p.nodes[U.esp]?.phase).toBe('cancelled');
    expect(p.nodes[U.esp]?.checked).toBe(false);
    const audit = await ana.ok<TransitionAuditResponse>(ana.get(`/api/state/${U.esp}/audit`));
    expect(audit.entries[0]).toMatchObject({ kind: 'timer-action', to: 'cancelled' });
  });

  it('the jobs of every account are rebuilt at start-up (a plan written before, a restore)', async () => {
    const userId = await userIdOf();
    await t.db.kysely.deleteFrom('timer_jobs').where('user_id', '=', userId).execute();
    await ana.ok(intent({ type: 'uncancel', nodeId: U.esp }));
    await t.db.kysely.deleteFrom('timer_jobs').where('user_id', '=', userId).execute();
    expect(await t.deps.timers.rescanAll()).toBeGreaterThanOrEqual(1);
    expect((await job())?.status).toBe('pending');
  });
});

describe('REQ_MATH_EXPIRY · the result of a closed goal period is stored once', () => {
  it('closes the period that ended (a later sweep changes nothing)', async () => {
    const userId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
    // Jump the job clock past the end of the current week of the series
    clock = Date.now() + 8 * 86_400_000;
    await t.db.kysely.transaction().execute(async (trx) => {
      const c = await t.deps.plans.ensureElements(trx, userId);
      await t.deps.timers.hook({ trx, userId, rev: c.rev, reason: 'timer', plan: c.plan, def: c.def, touched: [] });
    });
    const r = await t.deps.timers.runDue(500);
    expect(r.done).toBeGreaterThanOrEqual(1);
    const rows = await t.db.kysely.selectFrom('goal_periods').selectAll().where('user_id', '=', userId).where('node_uid', '=', U.cam).execute();
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.every((x) => x.status === 'achieved' || x.status === 'failed')).toBe(true);
    const again = await t.deps.timers.runDue(500);
    void again;
    expect((await t.db.kysely.selectFrom('goal_periods').selectAll().where('user_id', '=', userId).where('node_uid', '=', U.cam).execute()).length).toBe(rows.length);
  });
});

void profile;
