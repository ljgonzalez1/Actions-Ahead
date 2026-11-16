import { AUTO_REPLAY_MAX_S, FORMAT_VERSION, SECOND_MS } from '@plan/config';
import { applyOps, evaluatePlan, planIntent, type AttachmentMeta, type Change, type Intent, type NodeRecord, type OpInfo, type PlanResponse, type VersionedRecord } from '@plan/core';
import { planEdit, type EditOp } from '@plan/core/edit';
import { loadPlanDocument, loadPlanText, type PlanDocument } from '@plan/core/file';
import { touchedByEdit, type AnchorVerdict, type DevicePrefsRecord, type SyncHelloResponse } from '@plan/core/offline';

/**
 * A fake API for the tests of the offline layer, with the contract of the real one (checked against
 * PGlite in backend/test/offline.test.ts): one application per X-Op-Id with its kept answer and
 * receipt, base revisions merged when independent and refused when the same step changed, versions
 * of step records, the change log, the epoch header, devices and their preferences, and a hello that
 * judges an anchor with the server's clock. Failures can be injected: no network, an answer lost
 * after the commit, a slow commit.
 */

const json = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const error = (status: number, code: string, message = code) => json(status, { error: { code, message } });

export const ACCOUNT = { id: 7, uid: 'A'.repeat(64), username: 'ana' };
export const OTHER = { id: 8, uid: 'B'.repeat(64), username: 'bea' };
export const PLAN_UID = 'P'.repeat(64);
export const LINE = 'L'.repeat(64);
export const STEP_A = 'S'.repeat(63) + 'a';
export const STEP_B = 'S'.repeat(63) + 'b';
export const STEP_C = 'S'.repeat(63) + 'c';

export const PLAN_YAML = `format: ${FORMAT_VERSION}
plan:
  uid: "${PLAN_UID}"
  title: Test plan
lines:
  - uid: "${LINE}"
    id: HOUSE
    name: House
    steps:
      - { uid: "${STEP_A}", id: PURCHASE, title: Buy paint }
      - { uid: "${STEP_B}", id: PAINT, title: Paint the room, requires: PURCHASE }
      - { uid: "${STEP_C}", id: CLEAN, title: Clean }
`;

interface OpRow {
  info: OpInfo;
  route: string;
}

type LogEntry = Change & { seq: number };

export class FakeServer {
  now = Date.parse('2026-11-09T12:00:00Z');
  epoch = 'e'.repeat(32);
  user = ACCOUNT;
  doc: PlanDocument;
  rev = 1;
  nodes: Record<string, VersionedRecord> = {};
  seq = 0;
  log: LogEntry[] = [];
  ops = new Map<string, OpRow>();
  /** Files of the steps and lines (uploads), and the bytes each upload carried */
  files: AttachmentMeta[] = [];
  uploads: Array<{ opId: string | undefined; name: string; bytes: number }> = [];
  /** Room for files on the server: an upload past it is refused (attachment-quota) */
  quota = 50_000_000;
  devices = new Map<string, string>();
  prefs = new Map<string, DevicePrefsRecord>();
  /** Every request rejects as if there were no network */
  offline = false;
  /** Op ids whose answer is lost after the change was committed */
  cutAfterCommit = new Set<string>();
  /** Requests received (method and path) */
  requests: string[] = [];
  /** Applications of each op id (never more than one) */
  applied = new Map<string, number>();

  constructor() {
    const r = loadPlanText(PLAN_YAML);
    if (!r.document) throw new Error(`Bad test plan: ${JSON.stringify(r.issues)}`);
    this.doc = r.document;
  }

  head(): { seq: number; hash: string } {
    return { seq: this.seq, hash: this.seq ? `h${this.seq}` : '' };
  }

  snapshot(): PlanResponse {
    return {
      document: structuredClone(this.doc),
      rev: this.rev,
      hash: `r${this.rev}`,
      updatedAt: new Date(this.now).toISOString(),
      nodes: structuredClone(this.nodes),
      lines: {},
      tabs: [],
      lineTabs: {},
      attachments: [],
      storage: { used: 0, quota: 1, warn: 1 },
      backup: null,
      issues: [],
      seq: this.seq,
      seqHash: this.head().hash,
    };
  }

  private push(change: Change): void {
    this.seq++;
    this.log.push({ ...change, seq: this.seq } as LogEntry);
  }

  /** Another device edits the plan directly (no op id) */
  editElsewhere(ops: EditOp[]): void {
    const r = planEdit(this.doc, ops, { maxSteps: Number.POSITIVE_INFINITY });
    if (!r.ok || !r.load?.document) throw new Error('bad edit elsewhere');
    this.doc = r.load.document;
    this.rev++;
    this.push({ kind: 'plan', rev: this.rev, ops, reason: 'edit' } as Change);
  }

  /** Another device marks progress */
  intentElsewhere(intent: Intent): void {
    const res = this.applyIntent(intent);
    if ('error' in res) throw new Error(res.error);
  }

  titleOf(uid: string): string | undefined {
    return this.doc.lines.flatMap((l) => l.steps).find((s) => s.uid === uid)?.title;
  }

  private applyEdit(body: { rev: number; ops: EditOp[] }): { status: number; body: unknown } {
    let merged = false;
    if (body.rev !== this.rev) {
      const after = this.log.filter((e) => e.kind === 'plan' && e.rev > body.rev);
      if (after.some((e) => e.kind === 'plan' && !e.ops)) return { status: 409, body: { error: { code: 'plan-conflict', message: 'conflict' } } };
      const touched = new Set<string>();
      for (const e of after) if (e.kind === 'plan' && e.ops) for (const u of touchedByEdit(e.ops)) touched.add(u);
      if ([...touchedByEdit(body.ops)].some((u) => touched.has(u))) return { status: 409, body: { error: { code: 'plan-conflict', message: 'conflict' } } };
      merged = true;
    }
    const r = planEdit(this.doc, body.ops, { maxSteps: Number.POSITIVE_INFINITY });
    if (!r.ok || !r.load?.document) return { status: 422, body: { error: { code: 'plan-invalid', message: 'invalid', issues: r.issues } } };
    this.doc = r.load.document;
    this.rev++;
    this.push({ kind: 'plan', rev: this.rev, ops: body.ops, reason: 'edit' } as Change);
    return { status: 200, body: { rev: this.rev, uidMap: {}, issues: [], merged, ...this.head() } };
  }

  private applyIntent(intent: Intent, version?: number): { records: Record<string, VersionedRecord> } | { error: string; status: number } {
    const load = loadPlanDocument(this.doc, { maxSteps: Number.POSITIVE_INFINITY });
    const plan = load.plan;
    if (!plan) return { error: 'plan-invalid', status: 422 };
    const key = plan.uidToId[intent.nodeId];
    if (!key) return { error: 'step-not-found', status: 404 };
    if (version !== undefined && (this.nodes[intent.nodeId]?.version ?? 0) !== version) return { error: 'state-conflict', status: 409 };
    const byKey: Record<string, NodeRecord> = {};
    for (const [uid, rec] of Object.entries(this.nodes)) {
      const k = plan.uidToId[uid];
      if (k) byKey[k] = rec;
    }
    const ev = evaluatePlan(plan, byKey, new Date(this.now));
    const res = planIntent(plan, ev, { ...intent, nodeId: key } as Intent);
    if (res.rejected || !res.ops.length) return { records: {} };
    const next = applyOps(byKey, res.ops, new Date(this.now).toISOString());
    const records: Record<string, VersionedRecord> = {};
    for (const op of res.ops) {
      const node = plan.nodes[op.nodeId];
      const rec = next[op.nodeId];
      if (!node || !rec) continue;
      records[node.uid] = { ...rec, version: (this.nodes[node.uid]?.version ?? 0) + 1 };
    }
    Object.assign(this.nodes, records);
    this.push({ kind: 'state', records } as Change);
    return { records };
  }

  private token(device: string, plan: string, t: number): string {
    return `anchor.${this.user.uid}.${device}.${plan}.${this.epoch}.${t}`;
  }

  private verdict(token: string | null, device: string, plan: string): { verdict: AnchorVerdict; elapsedMs: number | null; confirmedAt: string | null } {
    if (!token) return { verdict: 'missing', elapsedMs: null, confirmedAt: null };
    const parts = token.split('.');
    if (parts.length !== 6 || parts[0] !== 'anchor') return { verdict: 'invalid', elapsedMs: null, confirmedAt: null };
    const [, account, dev, pl, epoch, t] = parts as [string, string, string, string, string, string];
    const at = Number(t);
    if (account !== this.user.uid || dev !== device || pl !== plan) return { verdict: 'scope', elapsedMs: null, confirmedAt: new Date(at).toISOString() };
    if (epoch !== this.epoch) return { verdict: 'epoch', elapsedMs: null, confirmedAt: new Date(at).toISOString() };
    const elapsedMs = this.now - at;
    if (elapsedMs < 0) return { verdict: 'clock', elapsedMs, confirmedAt: new Date(at).toISOString() };
    return { verdict: elapsedMs <= AUTO_REPLAY_MAX_S * SECOND_MS ? 'fresh' : 'stale', elapsedMs, confirmedAt: new Date(at).toISOString() };
  }

  /** The fetch of the tests */
  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input), 'http://plan.test');
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    this.requests.push(`${method} ${path}`);
    if (this.offline) throw new TypeError('Failed to fetch');
    const headers = (init.headers ?? {}) as Record<string, string>;
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (path === '/api/ping') return new Response(null, { status: 204 });
    if (path === '/api/auth/me') return json(200, { user: { id: this.user.id, uid: this.user.uid, username: this.user.username, role: 'user', locale: 'es_CL', profile: {}, profileIncomplete: false, apiAccess: false, prefs: {} } });
    if (path === '/api/config') return json(200, { version: 'test' });
    if (path === '/api/plan') return json(200, this.snapshot());
    if (path === '/api/sync') {
      const seq = Number(url.searchParams.get('seq'));
      const hash = url.searchParams.get('hash') ?? '';
      if (seq === this.seq && hash === this.head().hash) return json(200, { ...this.head(), reset: false, changes: [] });
      if (seq > this.seq || (seq > 0 && hash !== `h${seq}`)) return json(200, { ...this.head(), reset: true });
      return json(200, { ...this.head(), reset: false, changes: this.log.filter((e) => e.seq > seq) });
    }
    if (path === '/api/devices' && method === 'POST') {
      const uuid = String(body['uuid']);
      const owner = this.devices.get(uuid);
      if (owner && owner !== this.user.uid) return error(403, 'device-forbidden');
      this.devices.set(uuid, this.user.uid);
      return json(200, { device: { uuid, label: null, platform: null, createdAt: '', lastSeenAt: null }, created: !owner, epoch: this.epoch });
    }
    const prefsPath = /^\/api\/devices\/([^/]+)\/prefs\/([^/]+)$/.exec(path);
    if (prefsPath) {
      const [, uuid, plan] = prefsPath as unknown as [string, string, string];
      if (this.devices.get(uuid) !== this.user.uid) return error(this.devices.has(uuid) ? 403 : 409, this.devices.has(uuid) ? 'device-forbidden' : 'device-unknown');
      const key = `${uuid}|${plan}`;
      const cur = this.prefs.get(key) ?? { version: 0, data: {} as DevicePrefsRecord['data'], updatedAt: null };
      if (method === 'GET') return json(200, { prefs: cur });
      if (body['version'] !== cur.version) return error(409, 'device-prefs-conflict');
      const next = { version: cur.version + 1, data: body['data'] as DevicePrefsRecord['data'], updatedAt: new Date(this.now).toISOString() };
      this.prefs.set(key, next);
      return json(200, { prefs: next });
    }
    if (path === '/api/sync/hello') {
      const device = String(body['device']);
      if (this.devices.get(device) !== this.user.uid) return error(this.devices.has(device) ? 403 : 409, this.devices.has(device) ? 'device-forbidden' : 'device-unknown');
      const plan = String(body['plan']);
      const anchor = this.verdict((body['anchor'] as string | null) ?? null, device, plan);
      const res: SyncHelloResponse = {
        serverTime: new Date(this.now).toISOString(),
        serverTimeMs: this.now,
        epoch: this.epoch,
        account: this.user.uid,
        plan: { uid: PLAN_UID, rev: this.rev, ...this.head() },
        device: { uuid: device },
        compatible: { commandVersions: [1], formatVersion: FORMAT_VERSION, ready: true },
        anchor,
        next: { token: this.token(device, PLAN_UID, this.now), serverTime: new Date(this.now).toISOString(), rev: this.rev, epoch: this.epoch },
      };
      return json(200, res);
    }
    const opPath = /^\/api\/ops\/([^/]+)(\/abandon)?$/.exec(path);
    if (opPath) {
      const id = opPath[1] as string;
      const row = this.ops.get(id);
      if (opPath[2]) {
        if (!row) {
          this.ops.set(id, { info: { id, status: 'abandoned', httpStatus: null, result: null }, route: 'abandoned' });
          return json(200, { op: { id, status: 'abandoned', httpStatus: null, result: null } });
        }
        return json(200, { op: row.info });
      }
      return row ? json(200, { op: row.info }) : error(404, 'op-unknown');
    }
    const uploadPath = /^\/api\/(steps|lines)\/([^/]+)\/attachments$/.exec(path);
    if (uploadPath && method === 'POST') {
      const opId = headers['X-Op-Id'];
      const epoch = headers['x-sync-epoch'];
      if (epoch !== undefined && epoch !== this.epoch) return error(409, 'epoch-mismatch');
      if (opId) {
        const known = this.ops.get(opId);
        if (known?.info.status === 'done' || known?.info.status === 'failed') return json(known.info.httpStatus ?? 200, known.info.result);
      }
      const [, ownerKind, owner] = uploadPath as unknown as [string, 'steps' | 'lines', string];
      // A Blob of the browser or of Node (the tests keep files as Node's): what matters is its size
      const file = init.body && typeof init.body === 'object' && 'size' in init.body && 'arrayBuffer' in init.body ? (init.body as Blob) : null;
      const name = decodeURIComponent(headers['X-File-Name'] ?? '');
      const exists = ownerKind === 'lines' ? this.doc.lines.some((l) => l.uid === owner) : this.doc.lines.some((l) => l.steps.some((st) => st.uid === owner));
      const used = this.files.reduce((n, f) => n + f.size, 0);
      let out: { status: number; body: unknown };
      if (!file) out = { status: 400, body: { error: { code: 'invalid-body', message: 'body' } } };
      else if (!exists) out = { status: 404, body: { error: { code: ownerKind === 'lines' ? 'line-not-found' : 'step-not-found', message: 'gone' } } };
      else if (used + file.size > this.quota) out = { status: 409, body: { error: { code: 'attachment-quota', message: 'full' } } };
      else {
        const meta: AttachmentMeta = { uid: `f${String(this.files.length + 1).padStart(63, '0')}`, owner, ownerKind: ownerKind === 'lines' ? 'line' : 'step', kind: 'pdf', mime: file.type, name, storedName: name, size: file.size, width: null, height: null, pages: 1, position: this.files.length, createdAt: new Date(this.now).toISOString(), thumb: null };
        this.files.push(meta);
        this.uploads.push({ opId, name, bytes: file.size });
        const storage = { used: used + file.size, quota: this.quota, warn: this.quota };
        this.push({ seq: 0, kind: 'files', added: [meta], removed: [], storage });
        out = { status: 200, body: { attachment: meta, storage, ...this.head() } };
      }
      if (opId) this.ops.set(opId, { info: { id: opId, status: out.status < 300 ? 'done' : 'failed', httpStatus: out.status, result: out.body }, route: path });
      return json(out.status, out.body);
    }
    if ((path === '/api/plan/edit' || path === '/api/state/intent') && method === 'POST') {
      const opId = headers['X-Op-Id'];
      const epoch = headers['x-sync-epoch'];
      if (epoch !== undefined && epoch !== this.epoch) return error(409, 'epoch-mismatch');
      const device = headers['x-device-id'];
      if (device !== undefined && this.devices.get(device) !== this.user.uid) return error(this.devices.has(device) ? 403 : 409, this.devices.has(device) ? 'device-forbidden' : 'device-unknown');
      if (opId) {
        const known = this.ops.get(opId);
        if (known) {
          if (known.info.status === 'abandoned') return error(409, 'op-abandoned');
          if (known.info.status === 'done' || known.info.status === 'failed') return json(known.info.httpStatus ?? 200, known.info.result);
          return json(202, { op: { ...known.info, result: null } });
        }
      }
      let out: { status: number; body: unknown };
      if (path === '/api/plan/edit') out = this.applyEdit(body as unknown as { rev: number; ops: EditOp[] });
      else {
        const r = this.applyIntent(body['intent'] as Intent, Number(body['version']));
        out = 'error' in r ? { status: r.status, body: { error: { code: r.error, message: r.error } } } : { status: 200, body: { records: r.records, msg: { code: 'done', params: {} }, ...this.head() } };
      }
      if (opId) {
        this.ops.set(opId, { info: { id: opId, status: out.status < 300 ? 'done' : 'failed', httpStatus: out.status, result: out.body }, route: path });
        if (out.status < 300) this.applied.set(opId, (this.applied.get(opId) ?? 0) + 1);
        if (this.cutAfterCommit.has(opId)) {
          this.cutAfterCommit.delete(opId);
          throw new TypeError('The connection was cut after the commit');
        }
      }
      return json(out.status, out.body);
    }
    return error(404, 'not-found');
  };
}
