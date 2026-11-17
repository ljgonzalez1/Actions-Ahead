import { EXAMPLE_FOLDERS, EXAMPLE_LANGUAGES, EXAMPLE_REFERENCE_LANGUAGE, FILES, exampleFolderOf, type ExampleLanguage } from '@plan/config';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { loadPlanParts, loadPlanText, loadPlanUpload } from '../src/file/index.ts';
import { classifyNode, evaluatePlan, type CompiledPlan } from '../src/index.ts';
import { repoRoot, describeIssues } from './helpers.ts';

/** The examples of examples/<language> (root of the repository): every feature has an importable example (REQ_DOC_SCHEMA) */
const NOW = new Date('2026-11-09T12:00:00-03:00');
const dir = repoRoot();
const REF = EXAMPLE_REFERENCE_LANGUAGE;
/** The folder of the example `id` in `lang` (every example exists in the reference language) */
const folderOf = (id: string, lang: ExampleLanguage = REF): string => exampleFolderOf(id, lang) ?? `${id}-missing-in-${lang}`;
const read = (id: string, file = 'tasks.yaml', lang: ExampleLanguage = REF) => readFileSync(join(dir ?? '', FILES.examplesDir, lang, folderOf(id, lang), file), 'utf8');

describe.skipIf(!dir || !existsSync(join(dir ?? '', FILES.examplesDir, REF, folderOf('delivery-in-parts'))))('examples', () => {
  it('a delivery in parts gives the same plan as the single file (headers, footers, a line continued by uid)', () => {
    const one = loadPlanText(read('delivery-in-parts'), { now: NOW });
    const parts = loadPlanParts(
      [
        { name: 'plan.part2.yaml', text: read('delivery-in-parts', 'plan.part2.yaml') },
        { name: 'plan.part1.yaml', text: read('delivery-in-parts', 'plan.part1.yaml') },
      ],
      null,
      { now: NOW },
    );
    expect(parts.ok, describeIssues(parts)).toBe(true);
    expect(parts.files).toEqual(['plan.part1.yaml', 'plan.part2.yaml']);
    expect(parts.document?.lines).toEqual(one.document?.lines);
  });

  it('an update keeps what it does not name and deletes only what «delete» names by uid', () => {
    const base = loadPlanText(read('update-without-deleting'), { now: NOW });
    const r = loadPlanUpload(read('update-without-deleting', 'update.yaml'), base.document, { now: NOW, previous: base.definition });
    expect(r.ok, describeIssues(r)).toBe(true);
    const steps = r.document!.lines[0]!.steps;
    expect(steps.map((s) => s.id)).toEqual(['PAP_JUNTAR', 'PAP_ARCHIVAR', 'PAP_LISTO', 'PAP_ESCANEAR']);
    expect(steps.find((s) => s.id === 'PAP_ARCHIVAR')).toMatchObject({ uid: base.document!.lines[0]!.steps[1]!.uid, title: 'Archivar las boletas por año', requires: 'PAP_JUNTAR' });
    expect(r.update?.deleted.map((d) => d.id)).toEqual(['PAP_VIEJOS']);
  });

  it('the blocking example blocks both groups during the maintenance and the XOR group lets one in at a time', () => {
    const r = loadPlanText(read('room-blocking'), { now: NOW });
    const plan = r.plan!;
    const during = evaluatePlan(plan, {}, new Date('2026-11-09T10:00:00-03:00'));
    expect(during.nodes['CORO_ENSAYO']?.blockReason).toMatchObject({ kind: 'event', sources: ['SALA_MANT'] });
    expect(classifyNode(plan, during, 'CORO_ENSAYO')).toBe('waiting');
    const after = evaluatePlan(plan, {}, new Date('2026-11-09T18:00:00-03:00'));
    expect(after.nodes['CORO_ENSAYO']?.status).toBe('available');
  });

  it('the money, quantity, decision and group examples evaluate as their descriptions say', () => {
    const money = loadPlanText(read('saving-for-tuition'), { now: NOW });
    const ev = evaluatePlan(money.plan!, {}, NOW);
    // The declared ledger is progress: the loader keeps it in the definition (the database applies it)
    expect(money.definition?.tasks.find((t) => t.id === 'AHO_PIE')?.declared?.money?.map((m) => m.kind)).toEqual(['available', 'reserved', 'expected']);
    expect(ev.nodes['MAT_PAGO']?.status).toBe('locked');
    const routes = loadPlanText(read('trip-routes'), { now: NOW });
    expect(routes.definition?.tasks.find((t) => t.id === 'VIA_RUTAS')?.declared).toMatchObject({ chosen: ['Bus', 'Tren'], discarded: ['Avión'] });
    const boxes = loadPlanText(read('moving-boxes'), { now: NOW });
    expect(Object.keys(boxes.plan?.groups ?? {}).sort()).toEqual(['CASA', 'COCINA', 'DORMITORIOS', 'NINOS']);
    const walk = loadPlanText(read('walking-goal'), { now: NOW });
    expect(walk.plan?.nodes['SAL_CAMINAR']?.goal).toEqual({ successes: 5, of: null, period: { n: 1, unit: 'w' } });
  });

  it('the owner example (converted from an older format) keeps its uids and loads without problems', () => {
    const r = loadPlanText(read('the-reverse-tide'), { now: NOW });
    expect(r.ok, describeIssues(r).slice(0, 500)).toBe(true);
    expect(r.document?.plan.uid).toBe('8TCZhSUtgCvayFhFzDVLGTAmVVCmI5e2wSovvsIhgoICu8JGQbsB2FzyptWSPmea');
    expect(r.definition!.tasks.length).toBeGreaterThan(1000);
  });
});

/** What a plan is, whatever its language: uids, keys, kinds, lines, requirements (an option by its place); its dates show in the states compared below */
function shape(p: CompiledPlan) {
  const optionAt = (id: string, label: string | null | undefined): number | null => (label === null || label === undefined ? null : (p.nodes[id]?.options ?? []).findIndex((o) => o.label === label));
  return {
    nodes: Object.values(p.nodes)
      .map((n) => [n.id, n.uid, n.kind, n.lane, n.options?.length ?? 0, !!n.recurrence, !!n.quantity, !!n.money, n.group ?? null].join('|'))
      .sort(),
    edges: p.edges.map((e) => [e.from, e.to, e.kind, optionAt(e.from, e.option)].join('|')).sort(),
    lanes: p.lanes.map((l) => `${l.id}|${l.uid}`),
    groups: Object.keys(p.groups ?? {}).sort(),
  };
}

describe.skipIf(!dir || !existsSync(join(dir ?? '', FILES.examplesDir, 'en')))('the examples in English and Portuguese are the Spanish ones, translated', () => {
  it('every language has its folder of examples, and nothing else', () => {
    for (const lang of EXAMPLE_LANGUAGES) {
      const expected = Object.values(EXAMPLE_FOLDERS)
        .map((f) => f[lang])
        .filter((f): f is string => !!f)
        .sort();
      expect(readdirSync(join(dir ?? '', FILES.examplesDir, lang)).filter((f) => f !== 'README.md').sort(), lang).toEqual(expected);
    }
  });

  for (const [id, folders] of Object.entries(EXAMPLE_FOLDERS))
    for (const lang of ['en', 'pt'] as const) {
      const folder = folders[lang];
      if (!folder) continue;
      it(`${lang}/${folder} is ${id}: the same files, uids, keys, requirements and states, with its texts in its language`, () => {
        const files = readdirSync(join(dir ?? '', FILES.examplesDir, REF, folderOf(id))).filter((f) => f.endsWith('.yaml')).sort();
        expect(readdirSync(join(dir ?? '', FILES.examplesDir, lang, folder)).filter((f) => f.endsWith('.yaml')).sort()).toEqual(files);
        const es = loadPlanText(read(id), { now: NOW });
        const tr = loadPlanText(read(id, 'tasks.yaml', lang), { now: NOW });
        expect(tr.ok, describeIssues(tr).slice(0, 400)).toBe(true);
        expect(tr.issues.map((i) => i.code)).toEqual(es.issues.map((i) => i.code));
        expect(shape(tr.plan!)).toEqual(shape(es.plan!));
        const a = evaluatePlan(es.plan!, {}, NOW);
        const b = evaluatePlan(tr.plan!, {}, NOW);
        for (const n of Object.keys(es.plan!.nodes)) expect(b.nodes[n]?.status, n).toBe(a.nodes[n]?.status);
        // The declared progress too (an option by its place)
        const declared = (r: typeof es) => (r.definition?.tasks ?? []).map((t) => [t.id, !!t.declared, t.declared?.chosen?.length ?? 0, t.declared?.money?.length ?? 0, t.declared?.occurrences?.length ?? 0]);
        expect(declared(tr)).toEqual(declared(es));
        // The texts for people are translated: in English no title of the Spanish plan is left; in
        // Portuguese only the words both languages share («Casa embalada», «Nota final»…)
        const esTitles = new Set(Object.values(es.plan!.nodes).map((n) => n.title).filter((t) => t && t.length > 6 && !/^[A-Z0-9 ·.-]+$/.test(t)));
        const titled = Object.values(tr.plan!.nodes).filter((n) => esTitles.has(n.title) && !/^(Due diligence|Marketing|Legal|ChileAtiende)$/.test(n.title));
        if (lang === 'en') expect(titled.map((n) => n.title)).toEqual([]);
        else expect(titled.length).toBeLessThanOrEqual(Math.ceil(esTitles.size * 0.25));
        // Updates and parts work as in Spanish
        if (files.includes('update.yaml')) {
          const up = loadPlanUpload(read(id, 'update.yaml', lang), tr.document, { now: NOW, previous: tr.definition });
          expect(up.ok, describeIssues(up)).toBe(true);
          const ref = loadPlanText(read(id), { now: NOW });
          const refUp = loadPlanUpload(read(id, 'update.yaml'), ref.document, { now: NOW, previous: ref.definition });
          expect(up.update?.deleted.map((d) => `${d.kind}:${d.id}`)).toEqual(refUp.update?.deleted.map((d) => `${d.kind}:${d.id}`));
          expect(up.update?.deleted.length).toBeGreaterThan(0);
        }
        if (files.includes('plan.part1.yaml')) {
          const parts = loadPlanParts(
            files.filter((f) => f.startsWith('plan.part')).map((f) => ({ name: f, text: read(id, f, lang) })),
            null,
            { now: NOW },
          );
          expect(parts.ok, describeIssues(parts)).toBe(true);
          expect(parts.document?.lines).toEqual(tr.document?.lines);
        }
      });
    }
});

describe.skipIf(!dir)('the format manual (REQ_DOC_SCHEMA)', () => {
  it('its field reference is generated from the specification and is up to date (npm run schema)', async () => {
    const { updateFormatManual, FORMAT_REFERENCE_BEGIN } = await import('../src/file/index.ts');
    const manual = readFileSync(join(dir ?? '', FILES.formatManual), 'utf8');
    expect(manual).toContain(FORMAT_REFERENCE_BEGIN);
    expect(updateFormatManual(manual)).toBe(manual);
    // Every key of the specification appears in the manual
    for (const key of ['selection', 'discarded', 'quantity', 'money', 'recurrence', 'retry', 'blocks', 'exclusive', 'groups', 'part', 'end', 'delete', 'private', 'started_at', 'priority']) expect(manual, key).toContain(`\`${key}\``);
    expect(manual).toMatch(/16,384/);
    expect(manual).toMatch(/1,048,576/);
    expect(manual).toMatch(/67,108,864/);
    expect(manual).toMatch(/10,000 nodes/);
  });
});

/**
 * The examples cover the whole format: every key of the JSON Schema and every fixed value it allows
 * appears in at least one example plan (the feature tour exists for that). A new field of the
 * specification therefore needs an example that uses it.
 */
describe.skipIf(!dir || !existsSync(join(dir ?? '', FILES.schemaDir, FILES.schemaFile)))('the examples cover every part of the format', () => {
  type Node = Record<string, unknown>;
  const schema = JSON.parse(readFileSync(join(dir ?? '', FILES.schemaDir, FILES.schemaFile), 'utf8')) as Node;
  const keys = new Map<string, readonly unknown[] | null>();
  const visit = (s: unknown, seen: Set<unknown>): void => {
    if (!s || typeof s !== 'object' || seen.has(s)) return;
    seen.add(s);
    const o = s as Node;
    const props = o['properties'] as Record<string, Node> | undefined;
    if (props)
      for (const [k, v] of Object.entries(props)) {
        const en = (v['enum'] ?? (v['items'] as Node | undefined)?.['enum'] ?? null) as readonly unknown[] | null;
        keys.set(k, [...(keys.get(k) ?? []), ...(en ?? [])]);
        visit(v, seen);
      }
    for (const k of ['oneOf', 'anyOf', 'allOf']) for (const x of (o[k] as unknown[] | undefined) ?? []) visit(x, seen);
    if (o['items']) visit(o['items'], seen);
    for (const k of ['$defs', 'definitions']) for (const d of Object.values((o[k] as Record<string, unknown> | undefined) ?? {})) visit(d, seen);
  };
  visit(schema, new Set());
  const usedKeys = new Set<string>();
  const usedValues = new Set<string>();
  const scan = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(scan);
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        usedKeys.add(k);
        if (['string', 'number', 'boolean'].includes(typeof x)) usedValues.add(`${k}=${String(x)}`);
        if (Array.isArray(x)) for (const y of x) if (typeof y === 'string') usedValues.add(`${k}=${y}`);
        scan(x);
      }
  };
  for (const lang of EXAMPLE_LANGUAGES)
    for (const folder of existsSync(join(dir ?? '', FILES.examplesDir, lang)) ? readdirSync(join(dir ?? '', FILES.examplesDir, lang)) : []) {
      const base = join(dir ?? '', FILES.examplesDir, lang, folder);
      if (!existsSync(join(base, 'tasks.yaml'))) continue;
      for (const f of readdirSync(base).filter((n) => /\.ya?ml$/.test(n))) scan(parseYaml(readFileSync(join(base, f), 'utf8')));
    }

  it('every key of the schema is used by an example', () => {
    expect([...keys.keys()].filter((k) => !usedKeys.has(k)).sort()).toEqual([]);
  });

  it('every fixed value of the schema is used by an example', () => {
    const missing = [...keys].flatMap(([k, values]) => [...new Set(values ?? [])].map((v) => `${k}=${String(v)}`)).filter((kv) => !usedValues.has(kv));
    expect(missing.sort()).toEqual([]);
  });
});
