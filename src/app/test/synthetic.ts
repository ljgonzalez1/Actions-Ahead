/**
 * AP2_ESCALA_QA: reproducible synthetic plans (same structure for a given size): `lines` columns of
 * chained steps, a requirement from the neighbouring line every `crossEvery` steps (density of
 * connections kept constant when the size changes), optionally heavy content (long descriptions,
 * tags, links) with the same number of steps, and optionally a hub step with many requirements and
 * successors.
 */

export interface SyntheticOptions {
  lines?: number;
  crossEvery?: number;
  heavy?: boolean;
  /** A step HUB with this many requirements and successors */
  hub?: { requires: number; successors: number };
}

const LOREM = 'Revisar los documentos, llamar a la oficina y confirmar la hora. Llevar la carpeta con las copias, el certificado y el comprobante de pago. Si falta algo, pedirlo antes del viernes y anotar quién respondió. ';

export function syntheticPlanText(nodes: number, o: SyntheticOptions = {}): string {
  const lines = Math.max(1, o.lines ?? Math.ceil(Math.sqrt(nodes / 2)));
  const cross = o.crossEvery ?? 4;
  const perLine = Math.ceil(nodes / lines);
  const out: string[] = ['format: 0.8.3', 'plan:', '  title: Plan sintético', '  start: "2026-11-04"', 'lines:'];
  let made = 0;
  for (let l = 0; l < lines && made < nodes; l++) {
    out.push(`  - id: L${l}`, `    name: Línea ${l}`, '    steps:');
    for (let s = 0; s < perLine && made < nodes; s++, made++) {
      const id = `L${l}_S${s}`;
      const req: string[] = [];
      if (s > 0) req.push(`L${l}_S${s - 1}`);
      if (l > 0 && s > 0 && s % cross === 0) req.push(`L${l - 1}_S${s - 1}`);
      const parts = [`id: ${id}`, `title: "Paso ${s} de la línea ${l}"`];
      if (req.length) parts.push(`requires: '${req.join(' and ')}'`);
      if (o.heavy) parts.push(`description: "${LOREM.repeat(3).trim()}"`, 'tags: [trámite, casa, banco, salud]', 'links: ["https://example.org/info"]');
      out.push(`      - { ${parts.join(', ')} }`);
    }
  }
  if (o.hub) {
    const reqs = Array.from({ length: o.hub.requires }, (_, i) => `H_REQ_${i}`);
    out.push('  - id: HUB', '    name: Centro', '    steps:');
    for (const r of reqs) out.push(`      - { id: ${r}, title: "Requisito ${r.slice(6)}" }`);
    out.push(`      - { id: HUB, title: "Paso con muchos vecinos", requires: '${reqs.join(' and ')}' }`);
    for (let i = 0; i < o.hub.successors; i++) out.push(`      - { id: H_NEXT_${i}, title: "Siguiente ${i}", requires: HUB }`);
  }
  return `${out.join('\n')}\n`;
}
