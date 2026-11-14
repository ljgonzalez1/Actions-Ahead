import { ASSISTANT_FLOW, PLAN_LIMITS, SERVER, TAB_LIMITS } from '@plan/config';
import { validateIntent, validateUidList } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { Readable } from 'node:stream';
import { deadlineFor } from '../../services/ack.ts';
import { changesSince } from '../../services/changes.ts';
import { invalidBody } from '../../services/errors.ts';
import { planEtag } from '../../services/plans.ts';
import { userOf, type AppDeps } from '../context.ts';
import { disposition, objectBody, RateLimiter } from '../input.ts';
import { RATE_LIMITS } from '@plan/config';

const UID = /^[A-Za-z0-9]{64}$/;
/** Changes that can be asked about (X-Op-Id) */
const OP = { config: { op: true } } as const;
/** The request of the assistant document (and its structure) fits whole; its length is checked by the service */
const DOCS_BODY = { bodyLimit: (ASSISTANT_FLOW.requestMax + ASSISTANT_FLOW.structureMax) * SERVER.jsonBytesPerChar + SERVER.jsonBodyLimitBytes } as const;

/** The plan of the signed-in user: snapshot, synchronization, edits, progress, tabs, files of the plan */
export function planRoutes(app: FastifyInstance, deps: AppDeps): void {
  const edits = new RateLimiter(RATE_LIMITS.editOps.windowMs, RATE_LIMITS.editOps.max);
  const syncs = new RateLimiter(RATE_LIMITS.syncChecks.windowMs, RATE_LIMITS.syncChecks.max);
  const docs = new RateLimiter(RATE_LIMITS.docxDownloads.windowMs, RATE_LIMITS.docxDownloads.max);
  const uidParam = (v: string): string => {
    if (!UID.test(v)) throw invalidBody('uid');
    return v;
  };

  // A strong ETag of the revision (AP2_API_CONTRATO): If-None-Match answers 304, If-Match guards an edit
  app.get('/api/plan', async (req, reply) => {
    const snap = await deps.plans.snapshot(userOf(req).id);
    const etag = planEtag(snap.rev, snap.hash);
    reply.header('ETag', etag);
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    return snap;
  });

  /** What changed since the head a client knows (other tabs, devices and apps) */
  app.get<{ Querystring: { seq?: string; hash?: string } }>('/api/sync', async (req) => {
    const me = userOf(req);
    syncs.take(`${me.id}|${req.ip}`);
    const seq = Number.parseInt(req.query.seq ?? '0', 10);
    const hash = typeof req.query.hash === 'string' ? req.query.hash.slice(0, 64) : '';
    return changesSince(deps.db, me.id, Number.isFinite(seq) ? seq : -1, hash);
  });

  app.post('/api/plan/edit', OP, async (req) => {
    const me = userOf(req);
    edits.take(String(me.id));
    const ifMatch = typeof req.headers['if-match'] === 'string' ? req.headers['if-match'].trim() : null;
    return deps.plans.edit(me, objectBody(req.body), deadlineFor(req, deps.cfg, 'minor'), req.ip, ifMatch);
  });

  app.post('/api/state/intent', OP, async (req) => {
    const me = userOf(req);
    edits.take(String(me.id));
    const v = validateIntent(req.body);
    if (!v.ok) throw invalidBody(v.field);
    return deps.plans.intent(me, v.value, deadlineFor(req, deps.cfg, 'minor'), req.ip);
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

  app.post('/api/plan/restore', OP, async (req) => deps.plans.restore(userOf(req), deadlineFor(req, deps.cfg, 'major'), req.ip));

  /* Document for an assistant (create / update): ONE .docx per operation, written as a stream, bounded by DOCX_GENERATION.timeoutMs */
  app.post('/api/docs/assistant', DOCS_BODY, async (req, reply) => {
    const me = userOf(req);
    docs.take(String(me.id));
    // The person left before the document was ready: stop building it
    const gone = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) gone.abort();
    });
    const r = await deps.docs.assistant(me, objectBody(req.body), gone.signal);
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    reply.header('Content-Disposition', disposition('attachment', r.fileName));
    reply.header('Content-Length', String(r.sizeBytes));
    await deps.audit.log(me, 'assistant-doc', String(objectBody(req.body)['mode']), req.ip);
    return reply.send(Readable.from(r.chunks));
  });
}
