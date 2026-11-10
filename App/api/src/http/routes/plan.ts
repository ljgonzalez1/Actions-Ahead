import { PLAN_LIMITS, REMOVE_LINES_CONFIRMATION, REPLACE_CONFIRMATIONS, SERVER, TAB_LIMITS } from '@plan/config';
import { validateIntent, validateUidList, type CorrectionRequest, type UploadIntent } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { deadlineFor } from '../../services/ack.ts';
import { changesSince } from '../../services/changes.ts';
import { invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { disposition, objectBody, readUploadFiles, RateLimiter } from '../input.ts';
import { PROGRESS_LIMITS, RATE_LIMITS, UI_TIMING } from '@plan/config';

const UID = /^[A-Za-z0-9]{64}$/;
/** Changes that can be asked about (X-Op-Id) */
const OP = { config: { op: true } } as const;

/** The plan of the signed-in user: snapshot, synchronization, edits, progress, tabs, files of the plan */
export function planRoutes(app: FastifyInstance, deps: AppDeps): void {
  const uploads = new RateLimiter(RATE_LIMITS.yamlUploads.windowMs, RATE_LIMITS.yamlUploads.max);
  const edits = new RateLimiter(RATE_LIMITS.editOps.windowMs, RATE_LIMITS.editOps.max);
  const syncs = new RateLimiter(RATE_LIMITS.syncChecks.windowMs, RATE_LIMITS.syncChecks.max);
  const docs = new RateLimiter(RATE_LIMITS.docxDownloads.windowMs, RATE_LIMITS.docxDownloads.max);
  const uidParam = (v: string): string => {
    if (!UID.test(v)) throw invalidBody('uid');
    return v;
  };
  const readCorrection = (body: Record<string, unknown>): CorrectionRequest => {
    const { uid, version, target } = body;
    if (typeof uid !== 'string' || !UID.test(uid)) throw invalidBody('uid');
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) throw invalidBody('version');
    if (target !== 'done' && target !== 'pending') throw invalidBody('target');
    return { uid, version, target };
  };

  app.get<{ Querystring: { device?: string } }>('/api/plan', async (req) => deps.plans.snapshot(userOf(req).id, req.query.device));

  /** What changed since the head a client knows (other tabs, devices and apps) */
  app.get<{ Querystring: { seq?: string; hash?: string; device?: string } }>('/api/sync', async (req) => {
    const me = userOf(req);
    syncs.take(`${me.id}|${req.ip}`);
    const seq = Number.parseInt(req.query.seq ?? '0', 10);
    const hash = typeof req.query.hash === 'string' ? req.query.hash.slice(0, 64) : '';
    const result = await changesSince(deps.db, me.id, Number.isFinite(seq) ? seq : -1, hash);
    const row = await deps.db.kysely.selectFrom('plans').select(['uid', 'epoch']).where('user_id', '=', me.id).executeTakeFirst();
    return { ...result, offlineAnchor: row ? await deps.plans.offlineAnchor(me.id, row.uid, row.epoch, req.query.device) : undefined };
  });

  app.post('/api/plan/edit', OP, async (req) => {
    const me = userOf(req);
    edits.take(String(me.id));
    return deps.plans.edit(me, objectBody(req.body), deadlineFor(req, deps.cfg, 'minor'), req.ip);
  });

  app.post('/api/state/intent', OP, async (req) => {
    const me = userOf(req);
    edits.take(String(me.id));
    const v = validateIntent(req.body);
    if (!v.ok) throw invalidBody(v.field);
    return deps.plans.intent(me, v.value, deadlineFor(req, deps.cfg, 'minor'), req.ip, objectBody(req.body)['offline']);
  });

  app.get<{ Params: { uid: string } }>('/api/state/:uid/attempts', async (req) =>
    deps.plans.stepAttempts(userOf(req).id, uidParam(req.params.uid)));

  app.post('/api/state/correction/preview', async (req) => {
    const me = userOf(req);
    edits.take(String(me.id));
    return deps.plans.inspectCorrection(me.id, readCorrection(objectBody(req.body)), deadlineFor(req, deps.cfg, 'minor'));
  });

  app.post('/api/state/correction/apply', OP, async (req) => {
    const me = userOf(req);
    edits.take(String(me.id));
    const body = objectBody(req.body);
    const { token, reason } = body;
    if (typeof token !== 'string' || !/^\d{13}\.[a-f0-9]{64}$/.test(token)) throw invalidBody('token');
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 240 || /[\x00-\x1f\x7f]/.test(reason)) throw invalidBody('reason');
    return deps.plans.correctProgress(me, readCorrection(body), token, reason.trim(), deadlineFor(req, deps.cfg, 'minor'), req.ip);
  });

  app.post('/api/state/complete-selection', OP, async (req) => {
    const me = userOf(req);
    edits.take(String(me.id));
    const body = objectBody(req.body)['steps'];
    if (!Array.isArray(body) || !body.length || body.length > PROGRESS_LIMITS.opsPerRequest) throw invalidBody('steps');
    const steps = body.map((item: unknown) => {
      const entry = objectBody(item);
      const result = validateIntent({ intent: { type: 'check', nodeId: entry['uid'] }, version: entry['version'] });
      if (!result.ok) throw invalidBody(result.field);
      return result.value;
    });
    return deps.plans.completeSelection(me.id, steps, deadlineFor(req, deps.cfg, 'major'));
  });

  app.put<{ Params: { uid: string } }>('/api/lines/:uid/state', OP, async (req) => {
    const b = objectBody(req.body);
    if (typeof b['collapsed'] !== 'boolean') throw invalidBody('collapsed');
    return deps.plans.lineState(userOf(req), uidParam(req.params.uid), b['collapsed'], deadlineFor(req, deps.cfg, 'minor'));
  });

  app.put<{ Params: { uid: string } }>('/api/lines/:uid/tabs', OP, async (req) => {
    const v = validateUidList(req.body, 'tabs', TAB_LIMITS.tabs);
    if (!v.ok) throw invalidBody(v.field);
    return deps.plans.setLineTabs(userOf(req), uidParam(req.params.uid), v.value, deadlineFor(req, deps.cfg, 'minor'));
  });

  /* Tabs */
  app.post('/api/tabs', OP, async (req) => deps.plans.createTab(userOf(req), objectBody(req.body), deadlineFor(req, deps.cfg, 'minor'), req.ip));
  app.patch<{ Params: { uid: string } }>('/api/tabs/:uid', OP, async (req) => deps.plans.updateTab(userOf(req), uidParam(req.params.uid), objectBody(req.body), deadlineFor(req, deps.cfg, 'minor')));
  app.delete<{ Params: { uid: string } }>('/api/tabs/:uid', OP, async (req) => deps.plans.deleteTab(userOf(req), uidParam(req.params.uid), deadlineFor(req, deps.cfg, 'minor'), req.ip));
  app.put<{ Params: { uid: string } }>('/api/tabs/:uid/lines', OP, async (req) => {
    const v = validateUidList(req.body, 'lines', PLAN_LIMITS.lines);
    if (!v.ok) throw invalidBody(v.field);
    return deps.plans.setTabLines(userOf(req), uidParam(req.params.uid), v.value, deadlineFor(req, deps.cfg, 'minor'));
  });
  app.put('/api/tabs/order', OP, async (req) => {
    const v = validateUidList(req.body, 'order', TAB_LIMITS.tabs);
    if (!v.ok) throw invalidBody(v.field);
    return deps.plans.orderTabs(userOf(req), v.value, deadlineFor(req, deps.cfg, 'minor'));
  });

  /* The plan as a file */
  app.get('/api/plan/yaml', async (req, reply) => {
    const me = userOf(req);
    const yaml = await deps.plans.yaml(me.id, [], true);
    reply.header('Content-Type', 'application/yaml; charset=utf-8');
    // Usernames chosen by the administrator may have characters file names cannot
    reply.header('Content-Disposition', disposition('attachment', `tasks.${me.username.replace(/[\\/:*?"<>|]+/g, '_')}.yaml`));
    reply.header('Cache-Control', 'private, no-store');
    return reply.send(yaml);
  });

  // A plan of up to MAX_UPLOAD_BYTES arrives inside JSON (every part of a split plan), with room for the escaping
  const uploadLimit = { bodyLimit: deps.cfg.maxUploadBytes * SERVER.yamlRequestFactor + SERVER.jsonBodyLimitBytes };

  /** «replace» or «modify» (APP_RUTAS_REEMPLAZAR_MODIFICAR); without it (tools, older apps) the API infers it */
  const intentOf = (b: Record<string, unknown>): UploadIntent | null => {
    const v = b['intent'];
    if (v === undefined || v === null) return null;
    if (v !== 'replace' && v !== 'modify') throw invalidBody('intent');
    return v;
  };
  const confirmationsOf = (b: Record<string, unknown>): string[] => {
    const v = b['confirmations'];
    if (v === undefined || v === null) return [];
    const allowed: readonly string[] = [...REPLACE_CONFIRMATIONS, REMOVE_LINES_CONFIRMATION];
    if (!Array.isArray(v) || v.length > allowed.length || !v.every((x) => typeof x === 'string' && allowed.includes(x))) throw invalidBody('confirmations');
    return v as string[];
  };

  // One YAML file or the parts of one plan (APP_YAML_MULTIPLES): together at most MAX_UPLOAD_BYTES
  app.post('/api/plan/upload/preview', { ...uploadLimit, ...OP }, async (req, reply) => {
    const me = userOf(req);
    uploads.take(String(me.id));
    const b = objectBody(req.body);
    reply.header('Cache-Control', 'private, no-store');
    return deps.plans.preview(me.id, readUploadFiles(b, deps.cfg.maxUploadBytes), intentOf(b));
  });

  app.post('/api/plan/upload/details', async (req, reply) => {
    const me = userOf(req);
    const { token, offset } = objectBody(req.body);
    if (typeof token !== 'string') throw invalidBody('token');
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > 2_147_483_647) throw invalidBody('offset');
    reply.header('Cache-Control', 'private, no-store');
    return deps.plans.previewPage(me.id, token, offset);
  });

  app.post('/api/plan/upload/apply', { ...uploadLimit, ...OP }, async (req) => {
    const me = userOf(req);
    const b = objectBody(req.body);
    return deps.plans.apply(me, b['token'], readUploadFiles(b, deps.cfg.maxUploadBytes), intentOf(b), confirmationsOf(b), deadlineFor(req, deps.cfg, 'major'), req.ip);
  });

  app.post('/api/plan/restore', OP, async (req) => deps.plans.restore(userOf(req), deadlineFor(req, deps.cfg, 'major'), req.ip));

  /* Document for an assistant (create / update), in the user's language */
  app.get<{ Querystring: Record<string, unknown> }>('/api/docs/assistant/draft', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return deps.docs.draft(userOf(req).id, req.query);
  });
  app.put('/api/docs/assistant/draft', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return deps.docs.saveDraft(userOf(req).id, objectBody(req.body));
  });

  app.post('/api/docs/assistant', async (req, reply) => {
    const me = userOf(req);
    docs.take(String(me.id));
    const signal = AbortSignal.timeout(UI_TIMING.assistantDocTimeoutMs);
    const r = await deps.docs.assistant(me, objectBody(req.body), signal);
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    reply.header('Content-Disposition', disposition('attachment', r.fileName));
    void deps.audit.log(me, 'assistant-doc', String(objectBody(req.body)['mode']), req.ip).catch(() => undefined);
    return reply.send(r.data);
  });
}
