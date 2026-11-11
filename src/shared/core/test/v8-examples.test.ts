import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadPlanParts, loadPlanText, loadPlanUpload } from '../src/file/index.ts';
import { classifyNode, evaluatePlan } from '../src/index.ts';
import { dataDir, describeIssues } from './helpers.ts';

/** The v8 examples of data/examples: every feature has an importable example (AP2_DOC_SCHEMA) */
const NOW = new Date('2026-11-09T12:00:00-03:00');
const dir = dataDir();
const read = (folder: string, file = 'tasks.yaml') => readFileSync(join(dir ?? '', 'examples', folder, file), 'utf8');

describe.skipIf(!dir || !existsSync(join(dir ?? '', 'examples', 'entrega-en-partes')))('v8 examples', () => {
  it('a delivery in parts gives the same plan as the single file (headers, footers, a line continued by uid)', () => {
    const one = loadPlanText(read('entrega-en-partes'), { now: NOW });
    const parts = loadPlanParts(
      [
        { name: 'plan.part2.yaml', text: read('entrega-en-partes', 'plan.part2.yaml') },
        { name: 'plan.part1.yaml', text: read('entrega-en-partes', 'plan.part1.yaml') },
      ],
      null,
      { now: NOW },
    );
    expect(parts.ok, describeIssues(parts)).toBe(true);
    expect(parts.files).toEqual(['plan.part1.yaml', 'plan.part2.yaml']);
    expect(parts.document?.lines).toEqual(one.document?.lines);
  });

  it('an update keeps what it does not name and deletes only what «delete» names by uid', () => {
    const base = loadPlanText(read('actualizar-sin-borrar'), { now: NOW });
    const r = loadPlanUpload(read('actualizar-sin-borrar', 'update.yaml'), base.document, { now: NOW, previous: base.definition });
    expect(r.ok, describeIssues(r)).toBe(true);
    const steps = r.document!.lines[0]!.steps;
    expect(steps.map((s) => s.id)).toEqual(['PAP_JUNTAR', 'PAP_ARCHIVAR', 'PAP_LISTO', 'PAP_ESCANEAR']);
    expect(steps.find((s) => s.id === 'PAP_ARCHIVAR')).toMatchObject({ uid: base.document!.lines[0]!.steps[1]!.uid, title: 'Archivar las boletas por año', requires: 'PAP_JUNTAR' });
    expect(r.update?.deleted.map((d) => d.id)).toEqual(['PAP_VIEJOS']);
  });

  it('the blocking example blocks both groups during the maintenance and the XOR group lets one in at a time', () => {
    const r = loadPlanText(read('bloqueo-sala'), { now: NOW });
    const plan = r.plan!;
    const during = evaluatePlan(plan, {}, new Date('2026-11-09T10:00:00-03:00'));
    expect(during.nodes['CORO_ENSAYO']?.blockReason).toMatchObject({ kind: 'event', sources: ['SALA_MANT'] });
    expect(classifyNode(plan, during, 'CORO_ENSAYO')).toBe('waiting');
    const after = evaluatePlan(plan, {}, new Date('2026-11-09T18:00:00-03:00'));
    expect(after.nodes['CORO_ENSAYO']?.status).toBe('available');
  });

  it('the money, quantity, decision and group examples evaluate as their descriptions say', () => {
    const money = loadPlanText(read('ahorro-matricula'), { now: NOW });
    const ev = evaluatePlan(money.plan!, {}, NOW);
    // The declared ledger is progress: the loader keeps it in the definition (the database applies it)
    expect(money.definition?.tasks.find((t) => t.id === 'AHO_PIE')?.declared?.money?.map((m) => m.kind)).toEqual(['available', 'reserved', 'expected']);
    expect(ev.nodes['MAT_PAGO']?.status).toBe('locked');
    const routes = loadPlanText(read('viaje-rutas'), { now: NOW });
    expect(routes.definition?.tasks.find((t) => t.id === 'VIA_RUTAS')?.declared).toMatchObject({ chosen: ['Bus', 'Tren'], discarded: ['Avión'] });
    const boxes = loadPlanText(read('cajas-mudanza'), { now: NOW });
    expect(Object.keys(boxes.plan?.groups ?? {}).sort()).toEqual(['CASA', 'COCINA', 'DORMITORIOS', 'NINOS']);
    const walk = loadPlanText(read('meta-caminar'), { now: NOW });
    expect(walk.plan?.nodes['SAL_CAMINAR']?.goal).toEqual({ successes: 5, of: null, period: { n: 1, unit: 'w' } });
  });

  it('the owner example (format 5 converted to 8) keeps its uids and loads without problems', () => {
    const r = loadPlanText(read('la-marea-inversa'), { now: NOW });
    expect(r.ok, describeIssues(r).slice(0, 500)).toBe(true);
    expect(r.document?.plan.uid).toBe('8TCZhSUtgCvayFhFzDVLGTAmVVCmI5e2wSovvsIhgoICu8JGQbsB2FzyptWSPmea');
    expect(r.definition!.tasks.length).toBeGreaterThan(1000);
  });
});

describe.skipIf(!dir)('the format manual (AP2_DOC_SCHEMA)', () => {
  it('its field reference is generated from the specification and is up to date (npm run schema)', async () => {
    const { updateFormatManual, FORMAT_REFERENCE_BEGIN } = await import('../src/file/index.ts');
    const manual = readFileSync(join(dir ?? '', 'README.md'), 'utf8');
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
