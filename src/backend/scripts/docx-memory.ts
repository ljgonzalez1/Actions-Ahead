/**
 * Memory and time of the Word for an assistant on a large plan (owner's item «Generate one single DOCX per
 * operation, writing its sections as a stream to reduce the memory peak»). Not part of the test
 * suite (it needs --expose-gc and a fresh process per measurement):
 *
 *   node --expose-gc --import tsx scripts/docx-memory.ts 16384 stream
 *   node --expose-gc --import tsx scripts/docx-memory.ts 100000 whole
 *   npm run bench:docx -w backend          (every size and mode, one process each)
 *
 * «stream» is what the server does: the YAML of the plan rendered one line at a time (renderYamlChunks)
 * and the XML deflated as it is written, the output kept only compressed. «whole» is the reference of an
 * in-memory build: the whole YAML string, the whole document.xml string, then zipped at once. The peak is
 * sampled every 5 ms (the streaming writer yields to the event loop) and before/after each phase.
 */
import { newUid } from '@plan/core';
import { renderYaml, renderYamlChunks, type PlanDocument } from '@plan/core/file';
import { strToU8, zipSync } from 'fflate';
import { spawnSync } from 'node:child_process';
import { buildAssistantDocx } from '../src/docs/assistant.ts';
import { linesOf } from '../src/docs/blocks.ts';
import { paragraph } from '../src/docs/ooxml.ts';
import { FORMAT_VERSION } from '@plan/config';

function bigPlan(n: number): PlanDocument {
  const perLine = Math.max(16, Math.ceil(n / 1000));
  const lines = [];
  for (let l = 0; l * perLine < n; l++) {
    const steps = [];
    for (let i = 0; i < perLine && l * perLine + i < n; i++) {
      const k = l * perLine + i;
      steps.push({
        uid: newUid(),
        id: `L${l}_S${k}`,
        title: `Step ${k}: review «document» number ${k}`,
        description: `Description of step ${k} with accented letters: café, naïve, jalapeño.`,
        ...(i ? { requires: `L${l}_S${k - 1}` } : {}),
        date: '2027-03-10 15:00',
        state: k % 3 ? 'pending' : 'done',
      });
    }
    lines.push({ uid: newUid(), id: `L${l}`, name: `Line ${l}`, goal: `L${l}_S${l * perLine + steps.length - 1}`, steps });
  }
  return { format: FORMAT_VERSION, plan: { uid: newUid(), title: 'Un plan grande' }, lines } as unknown as PlanDocument;
}

const MB = 1e6;
const gc = (): void => (globalThis as { gc?: () => void }).gc?.();

async function measure(n: number, mode: 'stream' | 'whole'): Promise<Record<string, number | string>> {
  const doc = bigPlan(n);
  gc();
  const base = process.memoryUsage();
  let peakHeap = base.heapUsed;
  let peakRss = base.rss;
  const sample = () => {
    const m = process.memoryUsage();
    peakHeap = Math.max(peakHeap, m.heapUsed);
    peakRss = Math.max(peakRss, m.rss);
  };
  const timer = setInterval(sample, 5);
  const t0 = performance.now();
  let size = 0;
  if (mode === 'stream') {
    const out = await buildAssistantDocx({
      mode: 'update',
      locale: 'es_CL',
      request: 'Move step 3',
      yaml: { [Symbol.iterator]: () => renderYamlChunks(doc) },
      planUid: doc.plan.uid,
      revision: 1,
      today: '2027-01-02',
      planTitle: 'Grande',
      appName: 'Action Plan',
    });
    sample();
    size = out.sizeBytes;
  } else {
    const yaml = renderYaml(doc);
    sample();
    const xml = [...linesOf([yaml])].map((l) => paragraph('Data', l)).join('');
    sample();
    const zipped = zipSync({ 'word/document.xml': strToU8(`<w:document><w:body>${xml}</w:body></w:document>`) });
    sample();
    size = zipped.length;
  }
  const ms = performance.now() - t0;
  clearInterval(timer);
  return { nodes: n, mode, ms: Math.round(ms), sizeMB: Number((size / MB).toFixed(1)), peakHeapMB: Math.round((peakHeap - base.heapUsed) / MB), peakRssMB: Math.round((peakRss - base.rss) / MB), planHeapMB: Math.round(base.heapUsed / MB) };
}

const [nArg, modeArg] = process.argv.slice(2);
if (nArg && (modeArg === 'stream' || modeArg === 'whole')) {
  console.log(JSON.stringify(await measure(Number(nArg), modeArg)));
} else {
  for (const n of [16_384, 100_000])
    for (const mode of ['stream', 'whole']) {
      const r = spawnSync(process.execPath, ['--expose-gc', '--max-old-space-size=8192', '--import', 'tsx', new URL(import.meta.url).pathname, String(n), mode], { encoding: 'utf8' });
      process.stdout.write(r.stdout || r.stderr);
    }
}
