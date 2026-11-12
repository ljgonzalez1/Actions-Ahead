import { FILE_LIMITS, HTTP_CACHE, RATE_LIMITS, REPLACE_CONFIRMATIONS, SERVER, UID_PATTERN, YAML_PARTS } from '@plan/config';
import { isValidTimeZone, type UploadChangesResponse, type UploadIntent } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { Readable } from 'node:stream';
import { deadlineFor } from '../../services/ack.ts';
import { invalidBody, notFound } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { disposition, objectBody, RateLimiter, readMultipart, readMultipartUpload, readUploadFiles, type UploadFiles } from '../input.ts';

/** Changes that can be asked about (X-Op-Id) */
const OP = { config: { op: true } } as const;
/** Characters of the YAML sent per chunk of the download stream */
const STREAM_CHUNK = 1 << 20;
const ZONE_MAX = 64;
const STAMP = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])_([01]\d|2[0-3])\.[0-5]\d$/;
const CHANGES_PAGE_MAX = 5000;
/** Fields besides the files of a multipart upload, and some room for their framing */
const MULTIPART_EXTRA_PARTS = 8;

/** «plan.YYYY-MM-DD_HH.MM.yaml» in a time zone (the person's, sent by the client; else the plan's; else UTC) */
export function yamlDownloadName(at: Date, zone: string | null): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: zone ?? 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `plan.${get('year')}-${get('month')}-${get('day')}_${get('hour')}.${get('minute')}.yaml`;
}

/** A long text as a stream of chunks (the download of a large plan never needs a second copy) */
function streamText(text: string): Readable {
  let i = 0;
  return new Readable({
    read() {
      if (i >= text.length) {
        this.push(null);
        return;
      }
      this.push(text.slice(i, i + STREAM_CHUNK), 'utf8');
      i += STREAM_CHUNK;
    },
  });
}

/**
 * The plan as YAML (owner's requests «Descargar un solo YAML completo» and «Ofrecer una carga directa de
 * YAML»; AP2_LIMITE_YAML, AP2_LIMITE_NGINX, AP2_YAML_PARTES_IMPORTAR, AP2_YAML_TXT, AP2_ACTUALIZAR_SIN_BORRAR,
 * AP2_DOCX_VALIDAR_CAMBIOS):
 *  · GET /api/plan/yaml — one complete file of any admitted size, streamed (`?private=1` adds the owner's
 *    private sections; `?tz=` names it in the person's zone).
 *  · POST /api/plan/upload/preview — multipart/form-data (`file` parts, or a pasted `text`, `route`
 *    replace | modify, optional `source`) or JSON (`{ files | text, intent }`): the bytes are counted as
 *    they arrive and refused past 67,108,864 before anything is decoded; the staged delivery is kept in
 *    PostgreSQL and its token returned.
 *  · POST /api/plan/upload/apply — `{ token, confirmations, deletions, approve }`.
 * Registered in their own plugin: the multipart parser exists only here.
 */
export function uploadRoutes(app: FastifyInstance, deps: AppDeps): void {
  const uploads = new RateLimiter(RATE_LIMITS.yamlUploads.windowMs, RATE_LIMITS.yamlUploads.max);
  const maxYaml = deps.cfg.maxUploadBytes;
  app.addContentTypeParser('multipart/form-data', async (req: { headers: Record<string, string | string[] | undefined> }, payload: AsyncIterable<Buffer>) =>
    readMultipart(payload, String(req.headers['content-type'] ?? ''), { maxBodyBytes: deps.cfg.transportMaxBytes, maxFileBytes: maxYaml, maxParts: YAML_PARTS.max + MULTIPART_EXTRA_PARTS }),
  );

  app.get<{ Querystring: { private?: string; tz?: string; stamp?: string } }>('/api/plan/yaml', async (req, reply) => {
    const me = userOf(req);
    const priv = req.query.private === '1' || req.query.private === 'true';
    const tz = typeof req.query.tz === 'string' && req.query.tz.length <= ZONE_MAX && isValidTimeZone(req.query.tz) ? req.query.tz : null;
    // The device's own local time, when it sends it (as the assistant document does): «YYYY-MM-DD_HH.MM»
    const stamp = typeof req.query.stamp === 'string' && STAMP.test(req.query.stamp) ? req.query.stamp : null;
    const c = await deps.plans.current(me.id);
    const planZone = typeof c.doc.plan.zone === 'string' && isValidTimeZone(c.doc.plan.zone) ? c.doc.plan.zone : null;
    const yaml = await deps.plans.yaml(me.id, [], { private: priv, userUid: me.uid });
    reply.header('Content-Type', 'application/yaml; charset=utf-8');
    reply.header('Content-Disposition', disposition('attachment', stamp ? `plan.${stamp}.yaml` : yamlDownloadName(new Date(), tz ?? planZone)));
    reply.header('Cache-Control', priv ? 'private, no-store' : `private, max-age=${HTTP_CACHE.downloadMaxAgeS}`);
    reply.header('X-Plan-Rev', String(c.rev));
    if (priv) await deps.audit.log(me, 'plan-export-private', '', req.ip);
    return reply.send(streamText(yaml));
  });

  /*
   * AP2_ADMIN_YAML: the administrator downloads the plan of any account as YAML, without asking it
   * (`?private=1` with its private sections). Every download is written in the activity log.
   */
  app.get<{ Params: { id: string }; Querystring: { private?: string } }>('/api/admin/users/:id/plan/yaml', { config: { roles: 'admin' } }, async (req, reply) => {
    const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : 0;
    const u = id > 0 ? await deps.accounts.byId(id, true) : null;
    if (!u || u.role !== 'user') throw notFound('not-found', 'That account does not exist');
    const priv = req.query.private === '1' || req.query.private === 'true';
    const c = await deps.plans.current(u.id);
    const planZone = typeof c.doc.plan.zone === 'string' && isValidTimeZone(c.doc.plan.zone) ? c.doc.plan.zone : null;
    const yaml = await deps.plans.yaml(u.id, [], { private: priv, userUid: u.uid });
    const name = yamlDownloadName(new Date(), planZone).replace(/^plan\./, `plan.${u.username.replace(/[^A-Za-z0-9._-]/g, '_')}.`);
    reply.header('Content-Type', 'application/yaml; charset=utf-8');
    reply.header('Content-Disposition', disposition('attachment', name));
    reply.header('Cache-Control', 'private, no-store');
    reply.header('X-Plan-Rev', String(c.rev));
    await deps.audit.log(userOf(req), 'admin-plan-yaml', `${u.username}${priv ? ' (private)' : ''}`, req.ip);
    return reply.send(streamText(yaml));
  });

  /** «replace» or «modify» (APP_RUTAS_REEMPLAZAR_MODIFICAR); without it (tools, older apps) the API infers it */
  const intentOf = (v: unknown): UploadIntent | null => {
    if (v === undefined || v === null || v === '') return null;
    if (v !== 'replace' && v !== 'modify') throw invalidBody('route');
    return v;
  };
  const sourceOf = (v: unknown): 'upload' | 'assistant' => {
    if (v === undefined || v === null || v === '' || v === 'upload') return 'upload';
    if (v === 'assistant') return 'assistant';
    throw invalidBody('source');
  };
  const confirmationsOf = (v: unknown): string[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > REPLACE_CONFIRMATIONS.length || !v.every((x) => typeof x === 'string' && (REPLACE_CONFIRMATIONS as readonly string[]).includes(x))) throw invalidBody('confirmations');
    return v as string[];
  };
  const deletionsOf = (v: unknown): string[] | undefined => {
    if (v === undefined || v === null) return undefined;
    if (!Array.isArray(v) || v.length > FILE_LIMITS.planNodes || !v.every((x) => typeof x === 'string' && UID_PATTERN.test(x))) throw invalidBody('deletions');
    return [...new Set(v as string[])];
  };

  // JSON uploads carry the YAML escaped: room for twice the YAML (multipart has its own counting parser)
  const jsonLimit = { bodyLimit: maxYaml * SERVER.yamlRequestFactor + SERVER.jsonBodyLimitBytes };

  app.post('/api/plan/upload/preview', { ...jsonLimit, ...OP }, async (req) => {
    const me = userOf(req);
    uploads.take(String(me.id));
    let up: UploadFiles;
    let route: unknown;
    let source: unknown;
    if (Array.isArray(req.body)) {
      const m = readMultipartUpload(req.body, maxYaml);
      up = m.upload;
      route = m.fields['route'] ?? m.fields['intent'];
      source = m.fields['source'];
    } else {
      const b = objectBody(req.body);
      up = readUploadFiles(b, maxYaml);
      route = b['route'] ?? b['intent'];
      source = b['source'];
    }
    return deps.plans.preview(me, up, intentOf(route), sourceOf(source));
  });

  /** Every change of a staged preview, paged (AP2_CAMBIOS_EXTENDER «View all»: thousands of changes) */
  app.get<{ Querystring: { token?: string; offset?: string; limit?: string } }>('/api/plan/upload/changes', async (req) => {
    const me = userOf(req);
    const offset = Number.parseInt(req.query.offset ?? '0', 10);
    const limit = Number.parseInt(req.query.limit ?? String(CHANGES_PAGE_MAX), 10);
    if (!Number.isInteger(offset) || offset < 0) throw invalidBody('offset');
    if (!Number.isInteger(limit) || limit < 1 || limit > CHANGES_PAGE_MAX) throw invalidBody('limit');
    return (await deps.plans.proposals.changes(deps.db.kysely, me.id, req.query.token, offset, limit)) satisfies UploadChangesResponse;
  });

  app.post('/api/plan/upload/apply', { ...jsonLimit, ...OP }, async (req) => {
    const me = userOf(req);
    const b = objectBody(req.body);
    const resent = b['files'] !== undefined || b['text'] !== undefined;
    const approve = b['approve'];
    if (approve !== undefined && (typeof approve !== 'string' || !/^[0-9a-f]{64}$/.test(approve))) throw invalidBody('approve');
    return deps.plans.apply(
      me,
      {
        token: b['token'],
        confirmations: confirmationsOf(b['confirmations']),
        ...(deletionsOf(b['deletions']) ? { deletions: deletionsOf(b['deletions']) } : {}),
        ...(typeof approve === 'string' ? { approve } : {}),
        ...(resent ? { upload: readUploadFiles(b, maxYaml) } : {}),
        intent: intentOf(b['route'] ?? b['intent']),
      },
      deadlineFor(req, deps.cfg, 'major'),
      req.ip,
    );
  });
}
