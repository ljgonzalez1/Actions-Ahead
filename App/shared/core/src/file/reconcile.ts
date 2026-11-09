import { levenshtein } from '../issues.ts';
import type { PlanDefinition, SourcePath } from '../model.ts';
import { deriveUid } from '../uid.ts';
import type { DocFix } from './build.ts';
import type { Ctx } from './ctx.ts';

/**
 * Identity reconciliation when a new document replaces the current plan (upload).
 *
 * The uid is the identity. But a file edited by a person or an assistant may bring:
 *  · an element without uid (or with an invalid one) that already existed with the same key → it
 *    recovers its uid
 *  · a repeated uid (a step was copied to create another) → the element whose key matches the one
 *    it had before keeps it; the other one gets a new uid
 *  · a slightly altered uid (1–3 different characters) in an element whose key existed with another
 *    uid that no longer appears → the previous uid is restored (typical copy mistake)
 */

/** Altered uids within this edit distance are restored */
const ALTERED_UID_DISTANCE = 3;

interface Entity {
  kind: 'plan' | 'line' | 'step';
  key: string;
  uid: string;
  path: SourcePath | null;
  set: (uid: string) => void;
}

export function reconcileIds(next: PlanDefinition, fixes: DocFix[], prev: PlanDefinition | null, ctx: Ctx): DocFix[] {
  const out = [...fixes];
  if (!prev) return out;
  const entities: Entity[] = [
    { kind: 'plan', key: '', uid: next.uid, path: ['plan'], set: (u) => (next.uid = u) },
    ...next.lanes.map((l) => ({ kind: 'line' as const, key: l.id, uid: l.uid, path: l.src, set: (u: string) => (l.uid = u) })),
    ...next.tasks.filter((t) => t.series === null).map((t) => ({ kind: 'step' as const, key: t.id, uid: t.uid, path: t.src, set: (u: string) => (t.uid = u) })),
  ];
  const uidPath = (e: Entity) => JSON.stringify([...(e.path ?? []), 'uid']);
  const fixed = new Set(fixes.filter((f) => f.key === 'uid').map((f) => JSON.stringify(f.path)));
  const write = (e: Entity): void => {
    if (!e.path) return;
    const k = uidPath(e);
    const existing = out.find((f) => JSON.stringify(f.path) === k);
    if (existing) existing.value = e.uid;
    else out.push({ path: [...e.path, 'uid'], key: 'uid', value: e.uid });
  };

  const prevByKey = new Map<string, string>();
  prevByKey.set('plan:', prev.uid);
  for (const l of prev.lanes) prevByKey.set(`line:${l.id}`, l.uid);
  for (const t of prev.tasks) if (t.series === null) prevByKey.set(`step:${t.id}`, t.uid);
  const prevUids = new Set(prevByKey.values());
  const used = new Set(entities.map((e) => e.uid));

  for (const e of entities) {
    const old = prevByKey.get(`${e.kind}:${e.key}`);
    if (!old || old === e.uid) continue;
    const wasFixed = e.path ? fixed.has(uidPath(e)) : false;
    const oldFree = !used.has(old);
    if (wasFixed && oldFree) {
      used.delete(e.uid);
      e.uid = old;
      e.set(old);
      used.add(old);
      write(e);
      ctx.issue('info', 'uid-recovered', { kind: e.kind, id: e.key }, e.path ?? undefined, { nodeId: e.kind === 'step' ? e.key : undefined });
      continue;
    }
    if (wasFixed && !oldFree) {
      // Repeated: the element that had that key before keeps it
      const holder = entities.find((x) => x !== e && x.uid === old);
      if (holder && prevByKey.get(`${holder.kind}:${holder.key}`) !== old) {
        const spare = e.uid;
        holder.uid = spare;
        holder.set(spare);
        e.uid = old;
        e.set(old);
        write(holder);
        write(e);
        ctx.issue('info', 'uid-recovered', { kind: e.kind, id: e.key }, e.path ?? undefined, { nodeId: e.kind === 'step' ? e.key : undefined });
      }
      continue;
    }
    // Altered uid: valid, unknown, very close to the previous one, and the previous one no longer appears
    if (!prevUids.has(e.uid) && oldFree && levenshtein(e.uid, old) <= ALTERED_UID_DISTANCE) {
      used.delete(e.uid);
      e.uid = old;
      e.set(old);
      used.add(old);
      write(e);
      ctx.issue('info', 'uid-recovered', { kind: e.kind, id: e.key }, e.path ?? undefined, { nodeId: e.kind === 'step' ? e.key : undefined });
    }
  }

  // Series instances derive their uid from the step that creates them
  const parentUid = new Map(next.tasks.filter((t) => t.series === null).map((t) => [t.id, t.uid]));
  for (const t of next.tasks) if (t.series) t.uid = deriveUid(parentUid.get(t.series.of) ?? t.uid, t.series.n);
  return out;
}
