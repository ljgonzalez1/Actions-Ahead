import {
  CLIENT_FILES,
  FALLBACK_LOCALE,
  FILE_LIMITS,
  FORMAT_VERSION,
  GROUP_LIMITS,
  LINE_KEY_MAX,
  LINE_KEY_MIN,
  LOCALES,
  PLAN_LIMITS,
  PRIORITY_LEVELS,
  PROGRESS_STATUSES,
  RETRY_LIMITS,
  STEP_KEY_MAX,
  TAB_ICONS,
  TAB_LIMITS,
  UID_LENGTH,
  YAML_PARTS,
  type LocaleCode,
} from '@plan/config';
import { describeFormatObjects } from '@plan/core/file';
import { localeSync } from '@plan/i18n/all';
import { createHash, randomInt } from 'node:crypto';
import { h1, h2, marker, note, person, rule, rules, title, warn, writeBlocks, type Block } from './blocks.ts';
import { edgeExamples } from './edge.ts';
import { exampleCases, type ExampleCase, type ExampleVariant } from './examples.ts';
import type { DocxMeta, DocxOutput, DocxStreamOptions } from './ooxml.ts';
import { wordsFor } from './text/index.ts';
import { dataBegin, dataEnd, requestEnd, requestStart, TECH, uidGenerator, type DocLimits, type TechContext } from './text/tech.ts';
import type { ExampleWords, Words } from './text/types.ts';

/**
 * Document for an AI assistant (ChatGPT, Claude, Gemini, Copilot…): ONE .docx per operation, to create a
 * plan or to change the current one, whatever the size of the plan (owner's item «Generar un Word
 * completo por operación con IA»). The person writes in the app what they want; the app builds this
 * document with everything the assistant needs; the person gives it to the assistant and uploads the
 * YAML it answers.
 *
 *   Part 0  for the person, in the language of the interface (owner's item «Localizar el paso cero»)
 *   Part A  context and authority     Part B  specification of format 0.8.3, examples, field reference
 *   Part C  the literal request (the only part that authorizes changes; C.1 and C.2 when editing)
 *   Part D  DATA: the template or the complete current plan, occupied uids, the base of the proposal
 *   Part E  allowed changes           Part F  the expected answer (single file or parts)
 *
 * The technical parts are English (AP2_DOC_IDIOMAS); the texts of the examples follow the person's
 * language. Rules, the request and the data are typed blocks (AP2_DOCX_SEPARAR): the request and the data
 * sit between markers that carry a random code of this document, so a text of the plan that imitates a
 * marker or a Part C cannot pass for one. The document is written as a stream (blocks.ts, ooxml.ts).
 */

export type AssistantMode = 'create' | 'update';

export interface AssistantOptions {
  mode: AssistantMode;
  /** Locale of the person (es_CL, fr-CA, pt…): Part 0 follows it exactly, the examples its words */
  locale: string;
  /** What the person wants, in their words (C.1 when editing) */
  request: string;
  /** Editing: the changes to the structure (C.2, optional) */
  structure?: string;
  /** D.1: the current file (update) or the template of a new plan (create), as text or as chunks read once */
  yaml: string | Iterable<string>;
  /** uid of the plan (occupied: the template keeps it) */
  planUid: string;
  /** Revision of the plan the document is based on (shown in D.2) */
  revision?: number | null;
  /** Reference date (YYYY-MM-DD) */
  today: string;
  planTitle: string;
  appName: string;
  /** Local date and time of the person, «YYYY-MM-DD_HH.MM»: the suggested name plan.<stamp>.yaml (APP_DOC_NOMBRE) */
  stamp?: string;
  /** Limits of the server (PLAN_STEPS_MAX and the YAML bytes of a delivery) */
  maxSteps?: number;
  maxBytes?: number;
  /** The code of the markers (random when not given: given only for reproducible example documents) */
  code?: string;
  /** Creation instant of the document (now when not given) */
  createdAt?: Date;
}

/** The locale of the interface for a locale code («es_CL», «es-CL» or only the language, «es») */
export function uiLocale(locale: string): LocaleCode {
  const norm = locale.trim().replace('-', '_').toLowerCase();
  const exact = LOCALES.find((l) => l.code.toLowerCase() === norm);
  if (exact) return exact.code;
  const base = norm.split('_')[0];
  return LOCALES.find((l) => l.language === base)?.code ?? FALLBACK_LOCALE;
}

/** Guillemets as the typography of the locale writes them (Canadian French: a non-breaking space inside) */
export function quoteFor(locale: LocaleCode, text: string): string {
  return locale === 'fr_CA' ? `« ${text} »` : `«${text}»`;
}

/**
 * Where a plan is uploaded, with the names the person sees in the app, on the route of the document
 * («Settings → Plan → Modify the current plan via AI or YAML»), quoted as the locale writes it
 */
export function uploadPath(locale: string, mode: AssistantMode = 'update'): string {
  const code = uiLocale(locale);
  const m = localeSync(code).m;
  return quoteFor(code, `${m.settings.title} → ${m.settings.folders.plan} → ${mode === 'create' ? m.routes.replace : m.routes.modify}`);
}

/** The suggested name of the file: plan.YYYY-MM-DD_HH.MM.yaml (the parts add .part1, .part2… before .yaml) */
export const STAMP_PATTERN = /^\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}$/;
export function planFileBase(stamp: string | undefined, now = new Date()): string {
  if (stamp && STAMP_PATTERN.test(stamp)) return `plan.${stamp}`;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `plan.${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}_${pad(now.getUTCHours())}.${pad(now.getUTCMinutes())}`;
}

/** Letters and digits that cannot be confused (no I, O, 0, 1) */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const DOC_CODE_LENGTH = 12;

/** The code of one document: random, so a text written before the document existed cannot carry it */
export function newDocCode(avoid: readonly string[] = []): string {
  for (;;) {
    const code = Array.from({ length: DOC_CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    if (!avoid.some((t) => t.includes(code))) return code;
  }
}

/** A code derived from a seed (example documents regenerated by «npm run docs» stay byte-identical) */
export function docCodeFromSeed(seed: string): string {
  const bytes = createHash('sha256').update(seed).digest();
  return Array.from(bytes.subarray(0, DOC_CODE_LENGTH), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

const fmtN = (n: number) => n.toLocaleString('en-US');
const MIB = 1024 * 1024;

/** «64 MiB (67,108,864 bytes)», «64 MB (64,000,000 bytes)» */
export function describeBytes(n: number): string {
  if (n > 0 && n % MIB === 0) return `${fmtN(n / MIB)} MiB (${fmtN(n)} bytes)`;
  if (n > 0 && n % 1_000_000 === 0) return `${fmtN(n / 1_000_000)} MB (${fmtN(n)} bytes)`;
  return `${fmtN(n)} bytes`;
}

export function docLimits(o: Pick<AssistantOptions, 'maxSteps' | 'maxBytes'> = {}): DocLimits {
  return {
    format: FORMAT_VERSION,
    uid: UID_LENGTH,
    stepKeyMax: STEP_KEY_MAX,
    lineKeyMin: LINE_KEY_MIN,
    lineKeyMax: LINE_KEY_MAX,
    tabKeyMax: TAB_LIMITS.keyMax,
    tabs: TAB_LIMITS.tabs,
    lines: PLAN_LIMITS.lines,
    groups: fmtN(GROUP_LIMITS.groups),
    groupDepth: GROUP_LIMITS.depth,
    repeat: PLAN_LIMITS.repeatTimes,
    retryDefault: RETRY_LIMITS.defaultMaxAttempts,
    retryMax: fmtN(RETRY_LIMITS.maxAttempts),
    nodesPerFile: fmtN(FILE_LIMITS.nodesPerFile),
    assistantNodes: fmtN(YAML_PARTS.splitAt),
    planNodes: fmtN(Math.min(o.maxSteps ?? FILE_LIMITS.planNodes, FILE_LIMITS.planNodes)),
    yamlBytes: describeBytes(o.maxBytes ?? CLIENT_FILES.yamlMaxBytes),
    parts: YAML_PARTS.max,
    icons: TAB_ICONS.join(', '),
    priorities: PRIORITY_LEVELS.join(', '),
    statuses: PROGRESS_STATUSES.join(', '),
  };
}

/** A small complete plan with texts in the person's language (keys always English): B.22 */
export function exampleYaml(e: ExampleWords): string {
  const u = (s: string) => `"${s.repeat(Math.ceil(UID_LENGTH / s.length)).slice(0, UID_LENGTH)}"`;
  return `format: ${FORMAT_VERSION}
plan:
  uid: ${u('Pl4nExample')}
  title: "${e.plan}"
  start: 2027-03-01
tabs:
  - uid: ${u('T4bHome')}
    id: HOME
    name: "${e.tabHome}"
    icon: house
  - uid: ${u('T4bMoney')}
    id: MONEY
    name: "${e.tabMoney}"
    icon: sack-dollar
lines:
  - uid: ${u('L1neHouse')}
    id: HOU
    name: "${e.lineHouse}"
    goal: HOU_MOVE
    priority: high
    tabs: [HOME]
    steps:
      - uid: ${u('St3pVisit')}
        id: HOU_VISIT
        title: "${e.visit}"
        date: 2027-03-06 10:00
        duration: 2 h
        address: "${e.address}"
        state: done
      - uid: ${u('St3pChoose')}
        id: HOU_CHOOSE
        type: decision
        title: "${e.choose}"
        requires: HOU_VISIT
        options: ["${e.optionA}", "${e.optionB}"]
        state: pending
      - uid: ${u('St3pAgain')}
        id: HOU_AGAIN
        title: "${e.optionB}"
        requires: HOU_CHOOSE="${e.optionB}"
        restarts: HOU_VISIT
        state: pending
      - uid: ${u('St3pSign')}
        id: HOU_SIGN
        title: "${e.sign}"
        requires: HOU_CHOOSE="${e.optionA}" and LOAN_OK
        due: HOU_VISIT + 10 d
        state: pending
      - uid: ${u('St3pMove')}
        id: HOU_MOVE
        type: milestone
        title: "${e.move}"
        requires: HOU_SIGN
  - uid: ${u('L1neLoan')}
    id: LOAN
    name: "${e.lineLoan}"
    goal: LOAN_OK
    priority: normal
    tabs: [MONEY, HOME]
    steps:
      - uid: ${u('St3pApply')}
        id: LOAN_APPLY
        title: "${e.apply}"
        not_before: 2027-03-02
        deadline: 2027-03-20
        tags: [${e.tag}]
        state: pending
      - uid: ${u('St3pWait')}
        id: LOAN_WAIT
        type: wait
        title: "${e.wait}"
        requires: LOAN_APPLY
        expected: { from: LOAN_APPLY.done + 5 bd, to: LOAN_APPLY.done + 10 bd }
        state: pending
      - uid: ${u('St3pOk')}
        id: LOAN_OK
        type: milestone
        title: "${e.ok}"
        requires: LOAN_WAIT
`;
}

function seriesYaml(e: ExampleWords): string {
  return `      - uid: "…"
        id: HEA_SESSION
        title: "${e.session}"
        repeat: { times: 8, every: 1 w, title: "${e.sessionN}" }
        date: 2027-03-08 18:00`;
}

function loopYaml(e: ExampleWords): string {
  return `      - uid: "…"
        id: EXM_STUDY
        title: "${e.study}"
      - uid: "…"
        id: EXM_TAKE
        title: "${e.exam}"
        requires: EXM_STUDY
      - uid: "…"
        id: EXM_RETRY
        title: "${e.retry}"
        requires: EXM_TAKE
        restarts: EXM_STUDY`;
}

/** A fixed code block: «===== BEGIN <label> =====» … «===== END <id> =====» */
const code = (label: string, text: string, end = label): Block => ({ type: 'code', begin: `===== BEGIN ${label} =====`, end: `===== END ${end} =====`, text });

/** Label of an example block of B.23: «EXAMPLE B.23.3.b · tasks.yaml · ✗ REJECTED (code)» */
export function verdictLabel(v: ExampleVariant['verdict']): string {
  switch (v.kind) {
    case 'accepted':
      return '✓ ACCEPTED';
    case 'rejected':
      return `✗ REJECTED (${v.code})`;
    case 'warned':
      return `⚠ WARNED (${v.code})`;
    case 'names':
      return 'FILE NAMES';
  }
}

function catalogBlocks(cases: readonly ExampleCase[]): Block[] {
  return cases.flatMap((c, i) => {
    const n = `B.23.${i + 1}`;
    const out: Block[] = [rule(`${n} ${c.title}`), ...rules(...c.text)];
    if (c.base) out.push(code(`EXAMPLE ${n}.base · tasks.yaml · BASE (the current plan)`, c.base, `EXAMPLE ${n}.base`));
    for (const v of c.variants) {
      const id = `${n}.${v.id}`;
      const withText = v.with?.length ? ` · with ${v.with.join(', ')} of ${n}.a` : '';
      if (!v.files.length) out.push(code(`EXAMPLE ${id} · no-file · ${verdictLabel(v.verdict)}${withText}`, `(only ${(v.with ?? []).join(', ')} of ${n}.a is uploaded)`, `EXAMPLE ${id}`));
      for (const f of v.files) out.push(code(`EXAMPLE ${id} · ${f.name} · ${verdictLabel(v.verdict)}${withText}`, f.yaml, `EXAMPLE ${id}`));
      out.push(rule(`→ ${v.note}`));
    }
    return out;
  });
}

/** B.25: every kind of object and every key, from the specification the importer runs (AP2_DOC_SCHEMA) */
export function fieldReferenceLines(): string[] {
  const plain = (s: string) => s.replace(/`([^`]*)`/g, '$1');
  return describeFormatObjects({ omitRoot: ['private'] }).flatMap((o, i) => [
    `B.25.${i + 1} ${o.title}: ${plain(o.desc)}`,
    ...o.fields.map((f) => `- ${f.key}: ${plain(f.type)}${f.required ? ', REQUIRED' : ''}${f.values ? `; ${plain(f.values)}` : ''}. ${plain(f.desc)}`),
  ]);
}

/** What D.2 says about the data of D.1, gathered while it is written */
interface DataStats {
  hash: ReturnType<typeof createHash>;
  lines: number;
  uids: number;
}

const UID_LINE = /\buid:\s*"?[A-Za-z0-9]{64}"?/g;

/** The chunks of D.1, read once and hashed as they pass (their lines are counted as they are written) */
function* observe(source: string | Iterable<string>, stats: DataStats): Generator<string> {
  const chunks = typeof source === 'string' ? [source] : source;
  for (const chunk of chunks) {
    stats.hash.update(chunk);
    yield chunk;
  }
}

function countLine(line: string, stats: DataStats): void {
  stats.lines++;
  if (line.includes('uid')) for (const _ of line.matchAll(UID_LINE)) stats.uids++;
}

export interface AssistantDocument {
  meta: DocxMeta;
  blocks: Block[];
  /** The code of its markers */
  code: string;
}

/** The typed blocks of the document (nothing is rendered yet: the data of D.1 is read while it is written) */
export function assistantDocument(o: AssistantOptions): AssistantDocument {
  const create = o.mode === 'create';
  const locale = uiLocale(o.locale);
  const m = localeSync(locale).m.areas.docx;
  const words: Words = wordsFor(locale);
  const base = planFileBase(o.stamp);
  const file = `${base}.yaml`;
  const request = o.request.trim();
  const structure = (o.structure ?? '').trim();
  const docCode = o.code ?? newDocCode([request, structure]);
  const c: TechContext = { create, code: docCode, file, base, language: words.name, l: docLimits(o) };
  const q = (s: string) => quoteFor(locale, s);
  const stats: DataStats = { hash: createHash('sha256'), lines: 0, uids: 0 };
  const names = { path: uploadPath(locale, o.mode), file, base };
  const t = TECH;
  const b = t.partB;
  void q;

  const requestBlocks = (section: string, text: string, empty: string): Block[] => [marker(requestStart(c, section)), text ? { type: 'request', text } : rule(empty), marker(requestEnd(c, section))];

  const blocks: Block[] = [
    title(create ? m.titleCreate : m.titleUpdate),
    person(m.generated({ date: o.today, app: o.appName, plan: o.planTitle })),
    { type: 'toc', heading: m.contents },

    // Part 0: the person, in the language of the interface
    h1(m.part0.heading),
    person(create ? m.part0.introCreate : m.part0.introUpdate({ plan: o.planTitle }), 'note'),
    h2(m.part0.stepsHeading),
    ...m.part0
      .steps(names)
      .split('\n')
      .map((s) => person(s, 'step')),
    person(m.part0.kept),
    h2(m.part0.saveHeading),
    ...m.part0
      .save(names)
      .split('\n')
      .map((s) => person(s, 'step')),
    h2(m.part0.problemsHeading),
    ...m.part0.problems.map((s) => person(s)),
    person(m.part0.safety, 'warn'),
    person(m.part0.dontEdit, 'warn'),

    // Part A: context and authority
    h1(t.partA.heading),
    h2(t.partA.appHeading),
    ...rules(...t.partA.app),
    h2(t.partA.fileHeading),
    ...rules(...t.partA.file(c)),
    h2(t.partA.roleHeading),
    ...rules(...t.partA.role(c)),
    h2(t.partA.authorityHeading),
    ...t.partA.authority(c).map((s, i) => (i < 3 ? warn(s) : rule(s))),
    h2(t.partA.scopeHeading),
    ...rules(...t.partA.scope),
    h2(t.partA.languageHeading),
    rule(t.partA.language(c)),
    ...(create ? [] : [h2(t.partA.sectionsHeading), rule(t.partA.sections)]),

    // Part B: specification of format 0.8.3
    h1(b.heading),
    h2(b.english.heading),
    warn(b.english.rule),
    ...rules(...b.english.details),
    code(b.english.tableLabel, b.english.pairs.map(([wrong, right]) => `${wrong.padEnd(28)} ✗   →   ${right}  ✓`).join('\n')),
    h2(b.procedureHeading),
    ...rules(...b.procedure(c)),
    h2(b.interpretHeading),
    ...rules(...b.interpret),
    h2(b.deduceHeading),
    ...rules(...b.deduce),
    h2(b.structureHeading),
    ...rules(...b.structure(c)),
    h2(b.idsHeading),
    ...rules(...b.ids(c)),
    code(b.uidLabel, uidGenerator(UID_LENGTH)),
    h2(b.containersHeading),
    ...rules(...b.containers(c)),
    h2(b.stepsHeading),
    ...rules(...b.steps(c)),
    h2(b.prioritiesHeading),
    ...rules(...b.priorities(c)),
    h2(b.requiresHeading),
    ...rules(...b.requires),
    h2(b.datesHeading),
    ...rules(...b.dates),
    h2(b.decisionsHeading),
    ...rules(...b.decisions),
    h2(b.amountsHeading),
    ...rules(...b.amounts),
    h2(b.recurrenceHeading),
    ...rules(...b.recurrence),
    h2(b.loopsHeading),
    ...rules(...b.loops(c)),
    h2(b.blockingHeading),
    ...rules(...b.blocking),
    h2(b.progressHeading),
    ...rules(...b.progress(c)),
    h2(b.timelineHeading),
    ...rules(...b.timeline),
    h2(b.neverHeading),
    ...rules(...b.never),
    h2(b.updateHeading),
    ...rules(...b.update(c)),
    h2(b.limitsHeading),
    ...rules(...b.limits(c)),
    h2(b.exampleHeading),
    rule(b.exampleIntro),
    code(b.exampleLabel, exampleYaml(words.example).trimEnd()),
    code(b.seriesLabel, seriesYaml(words.example)),
    code(b.loopLabel, loopYaml(words.example)),
    h2(b.catalogHeading),
    rule(b.catalogIntro),
    ...catalogBlocks(exampleCases(words.catalog)),
    h2(b.edgeHeading),
    rule(b.edgeIntro),
    ...edgeExamples(words).flatMap((e, i) => [rule(`B.24.${i + 1} ${e.title}`), rule(e.text), code(`B.24.${i + 1} ${b.goodLabel}`, e.good), ...(e.bad ? [code(`B.24.${i + 1} ${b.badLabel}`, e.bad)] : [])]),
    h2(b.referenceHeading),
    rule(b.referenceIntro),
    ...rules(...fieldReferenceLines()),
    h2(b.checklistHeading),
    ...rules(...b.checklist(c)),

    // Part C: the literal request, between the markers with the code of this document
    h1(create ? t.partC.headingCreate : t.partC.headingUpdate),
    person(create ? m.partC.noteCreate : m.partC.noteUpdate, 'note'),
    rule(t.partC.literal(c)),
    ...(create
      ? requestBlocks('C', request, t.partC.emptyCreate)
      : [h2(t.partC.tasksHeading), ...requestBlocks('C.1', request, t.partC.emptyTasks), h2(t.partC.structureHeading), person(m.partC.structureNote, 'note'), ...requestBlocks('C.2', structure, t.partC.emptyStructure)]),

    // Part D: DATA, read-only
    h1(create ? t.partD.headingCreate : t.partD.headingUpdate),
    rule(t.partD.reference({ date: o.today })),
    warn(t.partD.isData(c)),
    h2(create ? t.partD.templateHeading : t.partD.currentHeading),
    rule(create ? t.partD.templateText : t.partD.currentText),
    {
      type: 'data',
      begin: dataBegin(c, create ? t.partD.templateData : t.partD.currentData),
      end: dataEnd(c, 'D.1'),
      source: () => observe(o.yaml, stats),
      onLine: (line) => countLine(line, stats),
    },
    h2(t.partD.occupiedHeading),
    rule(() => (create ? t.partD.occupiedCreate({ planUid: o.planUid }) : t.partD.occupiedUpdate({ count: fmtN(stats.uids) }))),
    rule(() => t.partD.base({ plan: o.planUid, revision: o.revision === null || o.revision === undefined ? '(new)' : String(o.revision), lines: fmtN(stats.lines), digest: stats.hash.digest('hex') })),

    // Part E: allowed changes
    h1(t.partE.heading),
    create ? note(t.partE.introCreate) : warn(t.partE.introUpdate),
    ...rules(...(create ? t.partE.rulesCreate(c) : t.partE.rulesUpdate(c))),

    // Part F: the answer
    h1(t.partF.heading),
    ...rules(...t.partF.rules(c)),
  ];

  const meta: DocxMeta = {
    title: create ? m.titleCreate : m.titleUpdate,
    language: 'en-US',
    personLanguage: LOCALES.find((l) => l.code === locale)?.bcp47 ?? 'en-US',
    footer: m.footer({ app: o.appName }),
    createdAt: o.createdAt ?? new Date(),
    page: locale === 'en_US' ? 'letter' : 'a4',
  };
  return { meta, blocks, code: docCode };
}

/** The whole .docx, written as a stream (compressed chunks); `signal` aborts it between two paragraphs */
export async function buildAssistantDocx(o: AssistantOptions, opts: DocxStreamOptions = {}): Promise<DocxOutput & { code: string }> {
  const d = assistantDocument(o);
  const out = await writeBlocks(d.meta, d.blocks, opts);
  return { ...out, code: d.code };
}
