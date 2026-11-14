import { UID_PATTERN } from '@plan/config';
import type { NoteResponse, NotesResponse } from '@plan/core';
import type { FastifyInstance } from 'fastify';
import { invalidBody } from '../../services/errors.ts';
import { userOf, type AppDeps } from '../context.ts';
import { objectBody } from '../input.ts';

const OP = { config: { op: true } } as const;

/**
 * Notes of the signed-in person (APP_NOTAS): listed when the app opens their section, created,
 * saved with the floppy-disk button (a POST with the text) and deleted. Changes are operations that
 * can be asked about (X-Op-Id), like every change of the app.
 */
export function noteRoutes(app: FastifyInstance, deps: AppDeps): void {
  const uidOf = (v: string): string => {
    if (!UID_PATTERN.test(v)) throw invalidBody('uid');
    return v;
  };

  // v0.8.3: ?archived=1 lists the archived notes (archivedAt set)
  app.get<{ Querystring: { archived?: string } }>('/api/notes', async (req) => ({ notes: await deps.notes.list(userOf(req).id, req.query.archived === '1' || req.query.archived === 'true') }) satisfies NotesResponse);

  app.post<{ Params: { uid: string } }>('/api/notes/:uid/archive', OP, async (req) => ({ note: await deps.notes.setArchived(userOf(req).id, uidOf(req.params.uid), true) }) satisfies NoteResponse);

  app.post<{ Params: { uid: string } }>('/api/notes/:uid/restore', OP, async (req) => ({ note: await deps.notes.setArchived(userOf(req).id, uidOf(req.params.uid), false) }) satisfies NoteResponse);

  app.post('/api/notes', OP, async (req) => ({ note: await deps.notes.create(userOf(req).id, objectBody(req.body)) }) satisfies NoteResponse);

  app.post<{ Params: { uid: string } }>('/api/notes/:uid', OP, async (req) => ({ note: await deps.notes.save(userOf(req).id, uidOf(req.params.uid), objectBody(req.body)) }) satisfies NoteResponse);

  app.put<{ Params: { uid: string } }>('/api/notes/:uid/archive', OP, async (req) => {
    const archived = objectBody(req.body)['archived'];
    if (typeof archived !== 'boolean') throw invalidBody('archived');
    return { note: await deps.notes.setArchived(userOf(req).id, uidOf(req.params.uid), archived) } satisfies NoteResponse;
  });

  app.delete<{ Params: { uid: string } }>('/api/notes/:uid', OP, async (req, reply) => {
    await deps.notes.remove(userOf(req).id, uidOf(req.params.uid));
    return reply.code(204).send();
  });
}
