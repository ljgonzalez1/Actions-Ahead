import { FORMAT_VERSION, UID_LENGTH } from '@plan/config';
import type { CatalogWords } from './text/types.ts';

/**
 * B.23 of the document for assistants (REQ_DOC_EXAMPLES): a catalog of annotated fixtures, one case per
 * feature of the plan format, each with examples that are accepted (✓) and examples that are rejected or warned
 * about (✗) with the code the importer gives and how to fix it. Keys and fixed values are English; the
 * texts come from the words of the person's language. Every example is a COMPLETE delivery (one file, the
 * parts of a delivery, or an update over the base plan shown with it), so the block printed in the Word is
 * exactly what the tests load with the real importer (test/docs-examples.test.ts runs every block extracted
 * from the generated.docx: REQ_DOC_WORD_VALIDATE).
 */

export type Verdict = { kind: 'accepted' } | { kind: 'rejected'; code: string } | { kind: 'warned'; code: string } | { kind: 'names' };

export interface ExampleFile {
  name: string;
  yaml: string;
}

export interface ExampleVariant {
  /** «a», «b»…: the block is labelled B.23.<case>.<id> */
  id: string;
  verdict: Verdict;
  /** The files printed for this variant */
  files: ExampleFile[];
  /** Files of an earlier variant of the same case that this one is delivered with (printed once, above) */
  with?: string[];
  /** One sentence after the block: what it shows, or how to fix it (English) */
  note: string;
}

export interface ExampleCase {
  key: string;
  title: string;
  /** Explanation before the blocks (English, with the person's words quoted where they matter) */
  text: string[];
  /** Update cases: the current plan the update is applied to (printed as the BASE block) */
  base?: string;
  variants: ExampleVariant[];
}

/** A uid as it must look in an example (never usable: it repeats a readable seed) */
export function sampleUid(seed: string): string {
  const clean = seed.replace(/[^A-Za-z0-9]/g, '');
  return clean.repeat(Math.ceil(UID_LENGTH / clean.length)).slice(0, UID_LENGTH);
}

const q = (s: string) => `"${s}"`;
const F = `format: ${FORMAT_VERSION}`;
const one = (yaml: string, name = 'tasks.yaml'): ExampleFile[] => [{ name, yaml }];

/** A step written in block style (one key per line), as the document asks */
function step(indent: number, id: string, keys: string[]): string {
  const pad = ' '.repeat(indent);
  return [`${pad}- id: ${id}`, ...keys.map((k) => `${pad}  ${k}`)].join('\n');
}

/** A whole plan with one line (and optional extra root keys before «lines») */
function plan(title: string, line: { id: string; name: string; goal: string; extra?: string[] }, steps: string[], opts: { plan?: string[]; root?: string[]; more?: string[] } = {}): string {
  return [
    F,
    'plan:',
    `  title: ${q(title)}`,
    ...(opts.plan ?? []).map((p) => `  ${p}`),
    ...(opts.root ?? []),
    'lines:',
    `  - id: ${line.id}`,
    `    name: ${q(line.name)}`,
    `    goal: ${line.goal}`,
    ...(line.extra ?? []).map((x) => `    ${x}`),
    '    steps:',
    ...steps,
    ...(opts.more ?? []),
  ].join('\n');
}

const s = (id: string, ...keys: string[]) => step(6, id, keys);

export function exampleCases(w: CatalogWords): ExampleCase[] {
  const minimal = (format: string | number) =>
    [
      `format: ${format}`,
      'plan:',
      `  title: ${q(w.tripPlan)}`,
      'lines:',
      '  - id: TRIP',
      `    name: ${q(w.tripLine)}`,
      '    goal: TRIP_GO',
      '    steps:',
      s('TRIP_PASSPORT', `title: ${q(w.passport)}`),
      s('TRIP_GO', 'type: milestone', `title: ${q(w.travel)}`, 'requires: TRIP_PASSPORT'),
    ].join('\n');

  const dates = (fair: string) =>
    plan(w.tripPlan, { id: 'TRIP', name: w.tripLine, goal: 'TRIP_GO' }, [
      s('TRIP_FORM', `title: ${q(w.form)}`, 'date: 2027-03-10                  # a whole day: no time'),
      s('TRIP_FAIR', `title: ${q(w.fair)}`, `date: ${fair}`),
      s('TRIP_CALL', `title: ${q(w.call)}`, 'date: { from: "2027-03-10 16:30", to: "2027-03-10 18:30" }   # 17:30, give or take one hour'),
      s('TRIP_GO', 'type: milestone', `title: ${q(w.travel)}`, 'requires: TRIP_FORM and TRIP_FAIR and TRIP_CALL'),
    ]);

  const businessDays = (submit: string, rule: string) =>
    plan(w.paperPlan, { id: 'PAP', name: w.paperLine, goal: 'PAP_PICK' }, [s('PAP_SUBMIT', `title: ${q(w.submit)}`, ...(submit ? [submit] : [])), s('PAP_PICK', `title: ${q(w.pickUp)}`, 'requires: PAP_SUBMIT', `date: ${rule}`)], {
      plan: ['start: 2026-10-26', 'holidays: [2026-11-02]'],
    });

  const recurrence = (goal: string) =>
    plan(
      w.healthPlan,
      { id: 'HEA', name: w.healthLine, goal: 'HEA_WALK' },
      [
        s(
          'HEA_WALK',
          `title: ${q(w.walk)}`,
          'recurrence:',
          '  every: 1 d',
          '  from: "2026-11-02 07:00"',
          '  until: "2026-12-27"',
          '  duration: 30 min',
          '  exceptions:',
          '    - { original: "2026-11-05 07:00", moved_to: "2026-11-05 19:30" }',
          '    - { original: "2026-11-12 07:00", cancelled: true }',
          `  goal: ${goal}`,
          'state:',
          '  occurrences:',
          '    - { key: "2026-11-02 07:00", status: done, at: "2026-11-02 07:40" }',
          '    - { key: "2026-11-03 07:00", status: failed, at: "2026-11-03 23:59" }',
        ),
        s('HEA_GYM', `title: ${q(w.gym)}`, 'recurrence: { every: 1 w, on: [mon, wed, fri], from: "2026-11-02 19:00", count: 24, duration: 1 h }'),
      ],
      { plan: ['start: 2026-11-02', `zone: ${w.zone}`] },
    );

  const retry = (rule: string, pickRequires: boolean) =>
    plan(w.licensePlan, { id: 'LIC', name: w.licenseLine, goal: 'LIC_PICK' }, [
      s('LIC_LESSONS', `title: ${q(w.lessons)}`, 'state: done'),
      s('LIC_EXAM', `title: ${q(w.exam)}`, 'requires: LIC_LESSONS', `retry: ${rule}`, 'state:', '  attempts:', '    - { n: 1, outcome: failed, at: "2026-10-20 10:00" }'),
      s('LIC_PICK', `title: ${q(w.pickLicense)}`, ...(pickRequires ? ['requires: LIC_EXAM'] : [])),
    ]);

  const states = (paint: string) =>
    plan(w.homePlan, { id: 'HOME', name: w.homeLine, goal: 'HOME_DONE' }, [
      s('HOME_PAINT', `title: ${q(w.paint)}`, `state: ${paint}`),
      s('HOME_SHELF', `title: ${q(w.shelf)}`, 'state: { status: doing, started_at: "2026-11-03 18:00" }'),
      s('HOME_RUG', `title: ${q(w.rug)}`, 'state: { status: cancelled, at: "2026-11-01 12:00" }'),
      s('HOME_LAMP', `title: ${q(w.lamp)}`, 'state: { status: failed, at: "2026-10-30 17:00" }'),
      s('HOME_DONE', 'type: milestone', `title: ${q(w.homeDone)}`, 'requires: HOME_PAINT and HOME_SHELF'),
    ]);

  const cancel = (buy: string) =>
    plan(w.homePlan, { id: 'HOME', name: w.homeLine, goal: 'HOME_SOFA' }, [
      s('HOME_BUY', `title: ${q(w.buySofa)}`, `state: ${buy}`),
      s('HOME_GIFT', `title: ${q(w.askSofa)}`),
      s('HOME_SOFA', 'type: milestone', `title: ${q(w.haveSofa)}`, 'requires: HOME_BUY or HOME_GIFT'),
    ]);

  const waits = (applyType: string) =>
    plan(w.loanPlan, { id: 'BANK', name: w.loanLine, goal: 'BANK_OK' }, [
      s('BANK_APPLY', `title: ${q(w.applyLoan)}`, 'state: { done: true, at: 2026-11-02 }', ...(applyType ? [applyType] : [])),
      s('BANK_WAIT', 'type: wait', `title: ${q(w.waitAnswer)}`, 'requires: BANK_APPLY', 'expected: { from: BANK_APPLY.done + 5 bd, to: BANK_APPLY.done + 10 bd }', 'auto_complete: BANK_APPLY.done + 15 bd'),
      s('BANK_OK', 'type: milestone', `title: ${q(w.loanOk)}`, 'requires: BANK_WAIT'),
    ]);

  const quantity = (review: string) =>
    plan(w.readPlan, { id: 'READ', name: w.readLine, goal: 'READ_CLUB' }, [
      s('READ_BOOKS', `title: ${q(w.readBooks)}`, `quantity: { unit: ${q(w.books)}, required: 12 }`, 'state:', '  contributions:', '    - { id: october, amount: 4, at: 2026-10-31 }', '    - { id: november, amount: 2, at: 2026-11-05 }'),
      s('READ_REVIEW', `title: ${q(w.writeReview)}`, `requires: ${review}`),
      s('READ_TALK', `title: ${q(w.talk)}`, 'requires: "READ_BOOKS>=6"'),
      s('READ_CLUB', 'type: milestone', `title: ${q(w.joinClub)}`, 'requires: READ_BOOKS and READ_REVIEW and READ_TALK'),
    ]);

  const m = w.money;
  const money = (entries: string[]) =>
    plan(w.feePlan, { id: 'FEE', name: w.feeLine, goal: 'FEE_ENROLL' }, [
      s('FEE_PAY', `title: ${q(w.payFee)}`, `money: { currency: ${m.currency}, amount: ${q(m.amount)} }`, 'state:', '  money:', ...entries.map((e) => `    - ${e}`)),
      s('FEE_SEAT', `title: ${q(w.bookSeat)}`, 'requires: FEE_PAY.available'),
      s('FEE_ENROLL', 'type: milestone', `title: ${q(w.enrolled)}`, 'requires: FEE_PAY and FEE_SEAT'),
    ]);
  const ledger = [`{ id: savings, kind: available, amount: ${q(m.available)} }`, `{ id: rent, kind: reserved, amount: ${q(m.reserved)} }`, `{ id: grant, kind: expected, amount: ${q(m.expected)} }`];

  const single = (state: string) =>
    plan(w.carPlan, { id: 'CAR', name: w.carLine, goal: 'CAR_READY' }, [
      s('CAR_HOW', 'type: decision', `title: ${q(w.buyOrLease)}`, `options: [${q(w.buy)}, ${q(w.lease)}]`, `state: ${state}`),
      s('CAR_LOAN', `title: ${q(w.askLoan)}`, `requires: CAR_HOW=${q(w.buy)}`),
      s('CAR_SIGN', `title: ${q(w.signLease)}`, `requires: CAR_HOW=${q(w.lease)}`),
      s('CAR_READY', 'type: milestone', `title: ${q(w.carReady)}`, 'requires: CAR_LOAN or CAR_SIGN'),
    ]);
  const multiple = (state: string) =>
    plan(w.southPlan, { id: 'SOU', name: w.southLine, goal: 'SOU_BACK' }, [
      s('SOU_ROUTE', 'type: decision', `title: ${q(w.routes)}`, 'selection: multiple', `options: [${q(w.bus)}, ${q(w.train)}, ${q(w.plane)}]`, `state: ${state}`),
      s('SOU_BUS', `title: ${q(w.busTicket)}`, `requires: SOU_ROUTE=${q(w.bus)}`),
      s('SOU_TRAIN', `title: ${q(w.trainTicket)}`, `requires: SOU_ROUTE=${q(w.train)}`),
      s('SOU_FLY', `title: ${q(w.planeTicket)}`, `requires: SOU_ROUTE=${q(w.plane)}`),
      s('SOU_BACK', 'type: milestone', `title: ${q(w.back)}`, 'requires: SOU_BUS or SOU_TRAIN or SOU_FLY'),
    ]);

  const groups = (cycle: boolean, potsGroup: string) =>
    plan(
      w.packPlan,
      { id: 'PACK', name: w.packLine, goal: 'PACK_TRUCK' },
      [
        s('PACK_DISHES', `title: ${q(w.dishes)}`, 'group: KITCHEN'),
        s('PACK_POTS', `title: ${q(w.pots)}`, `group: ${potsGroup}`, 'requires: PACK_DISHES'),
        s('PACK_CLOTHES', `title: ${q(w.clothes)}`, 'group: BEDROOM'),
        s('PACK_BOOKS', `title: ${q(w.packBooks)}`, 'group: BEDROOM', 'requires: PACK_DISHES          # a requirement across boxes'),
        s('PACK_TRUCK', 'type: milestone', `title: ${q(w.truck)}`, 'requires: PACK_POTS and PACK_CLOTHES and PACK_BOOKS'),
      ],
      {
        root: [
          'groups:',
          '  - id: HOUSE',
          `    name: ${q(w.wholeHouse)}`,
          ...(cycle ? ['    parent: KITCHEN                # HOUSE inside KITCHEN inside HOUSE'] : []),
          '  - id: KITCHEN',
          `    name: ${q(w.kitchen)}`,
          '    parent: HOUSE',
          '    order: 1',
          '  - id: BEDROOM',
          `    name: ${q(w.bedroom)}`,
          '    parent: HOUSE',
          '    order: 2',
        ],
      },
    );

  const hall = (fixBlocks: string[], rehearse: string[]) =>
    [
      F,
      'plan:',
      `  title: ${q(w.hallPlan)}`,
      'lines:',
      '  - id: HALL',
      `    name: ${q(w.hallLine)}`,
      '    goal: HALL_FIX',
      '    steps:',
      s('HALL_FIX', `title: ${q(w.maintenance)}`, 'date: { from: "2027-01-11 09:00", to: "2027-01-11 18:00" }', ...fixBlocks),
      s('HALL_PAINT', `title: ${q(w.paintHall)}`, 'blocks:', '  targets: [PLAY_SET]', `  reason: ${q(w.wetPaint)}`, '  when: doing'),
      '  - id: PLAY',
      `    name: ${q(w.playLine)}`,
      '    goal: PLAY_SHOW',
      '    steps:',
      s('PLAY_REHEARSE', `title: ${q(w.rehearse)}`, ...rehearse),
      s('PLAY_SET', `title: ${q(w.buildSet)}`),
      s('PLAY_SHOW', 'type: milestone', `title: ${q(w.premiere)}`, 'requires: PLAY_REHEARSE and PLAY_SET and HALL_FIX'),
    ].join('\n');
  const blocksFix = ['blocks:', '  targets: [PLAY]                 # a whole line', `  reason: ${q(w.hallClosed)}`, '  when: window'];

  const exclusive = (choirFrom: string, choirTo: string) =>
    [
      F,
      'plan:',
      `  title: ${q(w.hallPlan)}`,
      'lines:',
      '  - id: PLAY',
      `    name: ${q(w.playLine)}`,
      '    goal: PLAY_REHEARSE',
      '    steps:',
      s('PLAY_REHEARSE', `title: ${q(w.rehearse)}`, 'date: { from: "2027-01-12 18:00", to: "2027-01-12 20:00" }', 'exclusive: HALL_SLOT'),
      '  - id: CHOIR',
      `    name: ${q(w.choirLine)}`,
      '    goal: CHOIR_SING',
      '    steps:',
      s('CHOIR_SING', `title: ${q(w.choirRehearse)}`, `date: { from: "${choirFrom}", to: "${choirTo}" }`, 'exclusive: HALL_SLOT'),
    ].join('\n');

  const priorities = (photo: string) =>
    plan(w.tripPlan, { id: 'VISA', name: w.visaLine, goal: 'VISA_OK', extra: ['priority: very_high'] }, [
      s('VISA_FORM', `title: ${q(w.visaForm)}`),
      s('VISA_PHOTO', `title: ${q(w.photo)}`, `priority: ${photo}`),
      s('VISA_OK', 'type: milestone', `title: ${q(w.visaOk)}`, 'requires: VISA_FORM and VISA_PHOTO'),
    ]);

  // Identity (REQ_UID_TAKEN): a base plan and an update that renames, moves, adds and deletes
  const U = {
    plan: sampleUid('Pl4nPapersExample'),
    pap: sampleUid('L1nePapersExample'),
    home: sampleUid('L1neHomeExample'),
    gather: sampleUid('St3pGatherExample'),
    file: sampleUid('St3pFileExample'),
    old: sampleUid('St3pOldPapersExample'),
    done: sampleUid('St3pPapersDoneExample'),
    shred: sampleUid('St3pShredExample'),
    sort: sampleUid('St3pSortExample'),
    scan: sampleUid('Nw3wScanGeneratedNow'),
  };
  const base = [
    F,
    'plan:',
    `  uid: ${q(U.plan)}`,
    `  title: ${q(w.paperPlan)}`,
    'lines:',
    `  - uid: ${q(U.pap)}`,
    '    id: PAP',
    `    name: ${q(w.paperLine)}`,
    '    goal: PAP_DONE',
    '    steps:',
    `      - uid: ${q(U.gather)}`,
    '        id: PAP_GATHER',
    `        title: ${q(w.gather)}`,
    '        state: done',
    `      - uid: ${q(U.file)}`,
    '        id: PAP_FILE',
    `        title: ${q(w.fileThem)}`,
    '        requires: PAP_GATHER',
    `      - uid: ${q(U.old)}`,
    '        id: PAP_OLD',
    `        title: ${q(w.oldPapers)}`,
    `      - uid: ${q(U.done)}`,
    '        id: PAP_DONE',
    '        type: milestone',
    `        title: ${q(w.papersDone)}`,
    '        requires: PAP_FILE',
    `  - uid: ${q(U.home)}`,
    '    id: HOME',
    `    name: ${q(w.homeLine)}`,
    '    goal: HOME_SHRED',
    '    steps:',
    `      - uid: ${q(U.sort)}`,
    '        id: HOME_SORT',
    `        title: ${q(w.sortReceipts)}`,
    `      - uid: ${q(U.shred)}`,
    '        id: HOME_SHRED',
    `        title: ${q(w.shred)}`,
  ].join('\n');
  const update = (opts: { mode?: boolean; deleteUid?: string; scanUid?: string }) =>
    [
      F,
      ...(opts.mode === false ? [] : ['mode: update']),
      'delete:',
      `  - { uid: ${q(opts.deleteUid ?? U.old)}, kind: step, id: PAP_OLD }`,
      'lines:',
      `  - uid: ${q(U.pap)}`,
      '    id: PAP',
      `    name: ${q(w.paperLine)}`,
      '    steps:',
      `      - uid: ${q(U.file)}        # occupied: the same uid, renamed`,
      '        id: PAP_FILE',
      `        title: ${q(w.fileByYear)}`,
      `      - uid: ${q(U.sort)}        # occupied: moved here from HOME, renamed key`,
      '        id: PAP_SORT',
      `        title: ${q(w.sortReceipts)}`,
      `      - uid: ${q(opts.scanUid ?? U.scan)}        # NEW: generated as in B.6`,
      '        id: PAP_SCAN',
      `        title: ${q(w.scan)}`,
      '        requires: PAP_GATHER',
    ].join('\n');

  const deduce = [
    plan(w.passportPlan, { id: 'PAS', name: w.passportLine, goal: 'PAS_PICK' }, [
      s('PAS_APPT', `title: ${q(w.bookAppt)}`),
      s('PAS_PHOTO', `title: ${q(w.takePhoto)}`),
      s('PAS_DOCS', `title: ${q(w.gatherDocs)}`),
      `      # MISSING: ${w.missingDate}`,
      s('PAS_GO', `title: ${q(w.goAppt)}`, 'requires: PAS_APPT and PAS_PHOTO and PAS_DOCS', `description: ${q(`MISSING: ${w.missingDate}`)}`),
      `      # ASSUMPTION: ${w.assumption}`,
      s('PAS_PICK', `title: ${q(w.pickPassport)}`, 'requires: PAS_GO', 'date: PAS_GO.done + 10 bd', `description: ${q(`ASSUMPTION: ${w.assumption}`)}`),
    ]),
    plan(w.passportPlan, { id: 'PAS', name: w.passportLine, goal: 'PAS_RENEW' }, [s('PAS_RENEW', `title: ${q(w.renewPassport)}`)]),
  ];

  // A delivery in two parts (REQ_YAML_PARTS_FORMAT): the line FAIR and the group STALLS continue in part 2
  const P = { plan: sampleUid('Pl4nFairExample'), fair: sampleUid('L1neFairExample'), log: sampleUid('L1neLogisticsExample'), stalls: sampleUid('Gr0upStallsExample') };
  const D = 'fair2027example01';
  const part = (index: number, body: string[], footer: string, format: string | number = FORMAT_VERSION) =>
    [`# plan.part${index}.yaml`, `format: ${format}`, `part: { plan: ${q(P.plan)}, delivery: ${D}, name: plan, index: ${index}, total: 2 }`, 'plan:', `  uid: ${q(P.plan)}`, `  title: ${q(w.fairPlan)}`, ...body, footer].join('\n');
  const part1 = part(
    1,
    [
      'groups:',
      `  - uid: ${q(P.stalls)}`,
      '    id: STALLS',
      `    name: ${q(w.stalls)}`,
      'lines:',
      `  - uid: ${q(P.fair)}`,
      '    id: FAIR',
      `    name: ${q(w.fairLine)}`,
      '    goal: FAIR_NOTICE',
      '    steps:',
      s('FAIR_PERMIT', `uid: ${q(sampleUid('St3pPermitExample'))}`, `title: ${q(w.permit)}`),
      s('FAIR_ASSIGN', `uid: ${q(sampleUid('St3pAssignExample'))}`, `title: ${q(w.assign)}`, 'requires: FAIR_PERMIT', 'group: STALLS'),
    ],
    `end: { delivery: ${D}, index: 1, total: 2, steps: 2, lines: 1 }`,
  );
  const part2 = (footerSteps: number, format: string | number = FORMAT_VERSION) =>
    part(
      2,
      [
        'lines:',
        `  - uid: ${q(P.fair)}             # the line FAIR continues: same uid, id and name`,
        '    id: FAIR',
        `    name: ${q(w.fairLine)}`,
        '    steps:',
        s('FAIR_NOTICE', `uid: ${q(sampleUid('St3pNoticeExample'))}`, `title: ${q(w.notice)}`, 'requires: FAIR_ASSIGN          # FAIR_ASSIGN is in part 1', 'group: STALLS                    # the group STALLS continues'),
        `  - uid: ${q(P.log)}`,
        '    id: LOG',
        `    name: ${q(w.logLine)}`,
        '    goal: LOG_TENTS',
        '    steps:',
        s('LOG_TENTS', `uid: ${q(sampleUid('St3pTentsExample'))}`, `title: ${q(w.tents)}`, 'requires: FAIR_PERMIT'),
      ],
      `end: { delivery: ${D}, index: 2, total: 2, steps: ${footerSteps}, lines: 2 }`,
      format,
    );

  const refs = (go: string, form: string) =>
    plan(w.tripPlan, { id: 'TRIP', name: w.tripLine, goal: 'TRIP_GO' }, [s('TRIP_FORM', `title: ${q(w.form)}`, ...(form ? [form] : [])), s('TRIP_GO', 'type: milestone', `title: ${q(w.travel)}`, `requires: ${go}`)]);

  return [
    {
      key: 'minimal',
      title: 'A minimal plan (a new plan on an empty account)',
      text: [`The smallest valid plan: «format: ${FORMAT_VERSION}», a «plan» with its title and one line with its goal. Without uids, the app generates them when the file is uploaded (B.6.5).`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(minimal(FORMAT_VERSION)), note: 'Accepted as it is on an empty account.' },
        { id: 'b', verdict: { kind: 'rejected', code: 'format-unsupported' }, files: one(minimal(1)), note: `Fix: write «format: ${FORMAT_VERSION}»; the app reads no other version.` },
      ],
    },
    {
      key: 'dates',
      title: 'Dates: a whole day, a range of days and a window around a time',
      text: [`«${w.form}» on a day without a time, «${w.fair}» from one day to another, and «${w.call}» at 17:30 give or take one hour (a range from 16:30 to 18:30).`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(dates('{ from: 2027-04-03, to: 2027-04-07 }')), note: 'A date without a time is a whole day; a range has «from» and «to».' },
        { id: 'b', verdict: { kind: 'rejected', code: 'range-reversed' }, files: one(dates('{ from: 2027-04-07, to: 2027-04-03 }')), note: 'Fix: «to» can never be before «from».' },
        { id: 'c', verdict: { kind: 'rejected', code: 'expr-not-canonical' }, files: one(dates('03/04/2027')), note: 'Fix: dates are YYYY-MM-DD (and HH:MM), never 03/04/2027.' },
      ],
    },
    {
      key: 'business-days',
      title: 'Five business days after a procedure (pending, Friday, holiday, correction)',
      text: [
        `«${w.pickUp}» is five business days after «${w.submit}» is done: «PAP_SUBMIT.done + 5 bd». While PAP_SUBMIT is not done, the date stays pending.`,
        'Done on Friday 2026-10-30, with the holiday Monday 2026-11-02: the count starts the day after the completion and skips the weekend and the holiday → Tuesday 3 (1), Wednesday 4 (2), Thursday 5 (3), Friday 6 (4), Monday 9 (5): 2026-11-09.',
        'If the person corrects the completion to Thursday 2026-10-29, the app recalculates it: 2026-11-06. That is why the date is written as a relative date, never computed by hand.',
      ],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(businessDays('', 'PAP_SUBMIT.done + 5 bd')), note: 'PAP_SUBMIT is pending: the date of PAP_PICK is pending too.' },
        { id: 'b', verdict: { kind: 'accepted' }, files: one(businessDays('state: { done: true, at: 2026-10-30 }   # a Friday', 'PAP_SUBMIT.done + 5 bd')), note: 'The app computes 2026-11-09 for PAP_PICK.' },
        { id: 'c', verdict: { kind: 'rejected', code: 'expr-not-canonical' }, files: one(businessDays('', 'PAP_SUBMIT.done + 5 business days')), note: 'Fix: the unit of business days is «bd».' },
      ],
    },
    {
      key: 'recurrence',
      title: 'Recurrences and a goal «5 of 7» per week',
      text: [
        `«${w.walk}» is ONE step that repeats every day, with one occurrence moved and one cancelled, and a weekly goal of five successes; «${w.gym}» repeats on Mondays, Wednesdays and Fridays, 24 times. Each occurrence keeps its original start as its key.`,
      ],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(recurrence('{ successes: 5, period: 1 w }')), note: 'One success counts per local day; a cancelled occurrence is not an opportunity.' },
        { id: 'b', verdict: { kind: 'rejected', code: 'count-goal-invalid' }, files: one(recurrence('{ successes: 8, of: 7, period: 1 w }')), note: 'Fix: «successes» can never be more than «of».' },
      ],
    },
    {
      key: 'retry',
      title: 'A loop with an exit: retrying the same step',
      text: [`«${w.exam}» is retried until it is passed, at most three times; each failed attempt stays in the history, and when it is passed the plan continues to «${w.pickLicense}».`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(retry('{ exit: [LIC_PICK], max_attempts: 3 }', true)), note: 'The exit LIC_PICK requires LIC_EXAM, as it must.' },
        { id: 'b', verdict: { kind: 'rejected', code: 'retry-exit-missing' }, files: one(retry('{ max_attempts: 3 }', true)), note: 'Fix: a retry needs «exit» (the steps it continues to) and/or «until».' },
        { id: 'c', verdict: { kind: 'rejected', code: 'retry-exit-unreachable' }, files: one(retry('{ exit: [LIC_PICK], max_attempts: 3 }', false)), note: 'Fix: every step of «exit» must require the retried step.' },
      ],
    },
    {
      key: 'states',
      title: 'Progress: doing (several at once), cancelled and failed',
      text: [`«${w.paint}» and «${w.shelf}» are both in progress; «${w.rug}» was cancelled by the person; «${w.lamp}» failed. The milestone has no «state»: it completes by itself.`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(states('{ status: doing, started_at: "2026-11-02 09:00" }')), note: 'doing records when it started; cancelled and failed record when they happened.' },
        { id: 'b', verdict: { kind: 'rejected', code: 'state-invalid' }, files: one(states('in_progress')), note: 'Fix: the value is «doing».' },
        { id: 'c', verdict: { kind: 'rejected', code: 'state-invalid' }, files: one(states('canceled')), note: 'Fix: the value is «cancelled», with a double «l».' },
      ],
    },
    {
      key: 'cancel',
      title: 'A cancelled step and an alternative that stays open',
      text: [`«${w.buySofa}» was cancelled, but «${w.haveSofa}» can still be reached through «${w.askSofa}» («or»).`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(cancel('cancelled')), note: 'A requirement on a cancelled step leaves the route; the other branch of the «or» stays open.' },
        { id: 'b', verdict: { kind: 'rejected', code: 'state-invalid' }, files: one(cancel('{ status: cancelled, done: true }')), note: 'Fix: «done: true» means status done; write only «status: cancelled».' },
      ],
    },
    {
      key: 'waits',
      title: 'A wait that completes by itself',
      text: [`«${w.waitAnswer}» usually arrives 5 to 10 business days after «${w.applyLoan}» and completes by itself after 15.`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(waits('')), note: '«expected» and «auto_complete» belong to steps «type: wait».' },
        { id: 'b', verdict: { kind: 'rejected', code: 'value-not-canonical' }, files: one(waits('type: waiting')), note: 'Fix: the kind is «wait».' },
      ],
    },
    {
      key: 'quantity',
      title: 'Partial requirements on a quantity',
      text: [`«${w.readBooks}» asks for 12 ${w.books}; 6 are contributed. «${w.writeReview}» only needs half of them and «${w.talk}» only 6: both are available already, while the step itself is not done.`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(quantity('"READ_BOOKS>=50%"')), note: 'A threshold never completes the step: only achieved ≥ required does.' },
        { id: 'b', verdict: { kind: 'rejected', code: 'requires-threshold-invalid' }, files: one(quantity('"READ_TALK>=50%"')), note: 'Fix: a threshold needs a step with «quantity» or «money».' },
      ],
    },
    {
      key: 'money',
      title: 'Money available, reserved, expected and a confirmed payment',
      text: [
        `«${w.payFee}» costs ${m.amount} ${m.currency}. ${m.available} are available and ${m.reserved} are reserved for something else, so the free money (${m.free}) covers it: «FEE_PAY.available» holds and «${w.bookSeat}» can be done. The grant applied for (${m.expected}) is expected and never counts.`,
        'Having the money is not paying it: FEE_PAY is done only with a confirmed payment (kind: paid) of at least its amount.',
      ],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(money(ledger)), note: 'FEE_PAY.available holds; FEE_PAY is not done.' },
        { id: 'b', verdict: { kind: 'accepted' }, files: one(money([...ledger, `{ id: payment1, kind: paid, amount: ${q(m.amount)}, at: "2026-11-05 10:00" }`])), note: 'With the confirmed payment, FEE_PAY is done.' },
        {
          id: 'c',
          verdict: { kind: 'rejected', code: 'money-currency-mismatch' },
          files: one(money([...ledger, `{ id: other, kind: available, amount: "100", currency: ${m.other} }`])),
          note: `Fix: an entry in another currency needs «rate» (${m.currency} per one ${m.other}) and «rate_date».`,
        },
        { id: 'd', verdict: { kind: 'rejected', code: 'money-invalid' }, files: one(money([`{ id: savings, kind: available, amount: ${q(m.tooPrecise)} }`])), note: `Fix: ${m.currency} amounts have at most ${m.decimals} decimals.` },
      ],
    },
    {
      key: 'decisions',
      title: 'Decisions: single, multiple, discarded options and requirements per option',
      text: [
        `A single decision: choosing «${w.lease}» closes it and enables only its branch.`,
        `A multiple decision: «${w.bus}» and «${w.train}» are chosen (both branches are enabled) and «${w.plane}» is discarded; the decision stays open (closed: false) and the discarded option can be restored.`,
      ],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(single(q(w.lease))), note: 'Each branch requires its option: KEY="Option".' },
        { id: 'b', verdict: { kind: 'accepted' }, files: one(multiple(`{ chosen: [${q(w.bus)}, ${q(w.train)}], discarded: [${q(w.plane)}], closed: false }`)), note: 'Discarding never closes the decision.' },
        { id: 'c', verdict: { kind: 'rejected', code: 'decision-discard-overlap' }, files: one(multiple(`{ chosen: [${q(w.bus)}], discarded: [${q(w.bus)}] }`)), note: 'Fix: an option is either chosen or discarded, never both.' },
        { id: 'd', verdict: { kind: 'rejected', code: 'state-invalid' }, files: one(single('done')), note: 'Fix: the state of a decision is the chosen option, never «done».' },
      ],
    },
    {
      key: 'groups',
      title: 'Boxes inside boxes, apart from the requirements',
      text: [`«${w.kitchen}» and «${w.bedroom}» are boxes inside «${w.wholeHouse}». A step of one box may require a step of another: containment is not a requirement.`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(groups(false, 'KITCHEN')), note: 'A box is done when everything inside it is done.' },
        { id: 'b', verdict: { kind: 'rejected', code: 'group-cycle' }, files: one(groups(true, 'KITCHEN')), note: 'Fix: a box cannot be inside itself (HOUSE inside KITCHEN inside HOUSE).' },
        { id: 'c', verdict: { kind: 'rejected', code: 'group-unknown' }, files: one(groups(false, 'PANTRY')), note: 'Fix: «group» must be the key of a box of «groups».' },
      ],
    },
    {
      key: 'blocks',
      title: 'Blocking events: a window that blocks a line, and a step that blocks while it is in progress',
      text: [`While «${w.maintenance}» lasts (its window), every step of the line «${w.playLine}» is blocked; while «${w.paintHall}» is in progress, «${w.buildSet}» is blocked. The blocks are computed: no «state» is written for them.`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(hall(blocksFix, [])), note: 'Targets are keys of lines and/or steps.' },
        {
          id: 'b',
          verdict: { kind: 'rejected', code: 'block-rule-cycle' },
          files: one(hall(['blocks: { targets: [PLAY_REHEARSE], when: window }'], ['blocks: { targets: [HALL_FIX], when: doing }'])),
          note: 'Fix: two events cannot block each other.',
        },
      ],
    },
    {
      key: 'exclusive',
      title: 'An exclusive (XOR) group: two activities compete for the same room',
      text: [`«${w.rehearse}» and «${w.choirRehearse}» use the same room (exclusive: HALL_SLOT): at most one of them is active at a time; the other waits.`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(exclusive('2027-01-12 20:00', '2027-01-12 22:00')), note: 'The windows follow each other: no conflict.' },
        { id: 'b', verdict: { kind: 'warned', code: 'exclusive-overlap' }, files: one(exclusive('2027-01-12 19:00', '2027-01-12 21:00')), note: 'Accepted with a warning and shown as a time conflict: move one window so they do not overlap.' },
      ],
    },
    {
      key: 'priorities',
      title: 'Priorities and inheritance',
      text: [`The line «${w.visaLine}» is very_high; «${w.visaForm}» inherits it and «${w.photo}» has its own priority, low.`],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(priorities('low')), note: 'Write «priority» on a step only when it differs from its line.' },
        { id: 'b', verdict: { kind: 'rejected', code: 'value-not-canonical' }, files: one(priorities('urgent')), note: 'Fix: the values are very_high, high, normal and low («urgent» → very_high or high).' },
        { id: 'c', verdict: { kind: 'rejected', code: 'value-not-canonical' }, files: one(priorities('secondary')), note: `Fix: «secondary» and «optional» do not exist in format ${FORMAT_VERSION}: write «low».` },
      ],
    },
    {
      key: 'identity',
      title: 'Editing keeps the uid; a new element gets a new one (update without deleting)',
      text: [
        `The BASE is the current plan. The update renames «${w.fileThem}» (same uid), moves «${w.sortReceipts}» from the line HOME to PAP (same uid, new key), adds «${w.scan}» with a NEW uid, and deletes PAP_OLD explicitly by its uid. PAP_GATHER, PAP_DONE and HOME_SHRED are not written: they are kept exactly as they are, with their progress.`,
        'The uids of the base are OCCUPIED: the new step never takes one of them.',
      ],
      base,
      variants: [
        {
          id: 'a',
          verdict: { kind: 'accepted' },
          files: one(update({})),
          note: 'The preview lists PAP_FILE as changed, PAP_SORT as moved, PAP_SCAN as created and PAP_OLD as deleted (the person confirms the deletion); everything else is unchanged.',
        },
        { id: 'b', verdict: { kind: 'rejected', code: 'delete-mode' }, files: one(update({ mode: false })), note: 'Fix: «delete» needs «mode: update» (without it, the file would be a whole plan).' },
        { id: 'c', verdict: { kind: 'rejected', code: 'delete-unknown' }, files: one(update({ deleteUid: sampleUid('St3pThatDoesNotExist') })), note: 'Fix: «delete» names an element by a uid that exists in the plan.' },
        {
          id: 'd',
          verdict: { kind: 'rejected', code: 'ref-unknown' },
          files: one(update({ scanUid: U.gather })),
          note: 'Fix: the uid of PAP_GATHER is occupied. Written on the new step, it CHANGES PAP_GATHER (its key becomes PAP_SCAN) instead of creating a step, and what required PAP_GATHER breaks. A new element always needs a new uid.',
        },
      ],
    },
    {
      key: 'deduce',
      title: 'Deducing the necessary steps, or keeping one action when the person asks for it',
      text: [
        `Request A: «${w.requestDeduce}». The necessary actions are deduced: three that can be done in parallel, the appointment that needs them, and the pickup. The unknown date is marked as missing and the supposed delay as an assumption.`,
        `Request B: «${w.requestSingle}». The person asked for one action: one step, nothing more.`,
      ],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(deduce[0] ?? ''), note: 'Inferred steps are fine; invented facts are not (B.4).' },
        { id: 'b', verdict: { kind: 'accepted' }, files: one(deduce[1] ?? ''), note: 'The scope of the person is respected.' },
      ],
    },
    {
      key: 'parts',
      title: 'A delivery in two parts: header, footer, a line and a group that continue, references between parts',
      text: [
        'Every part is a complete YAML file with its header «part» (right after «format») and its footer «end» (the last key). The line FAIR continues in part 2 with the same uid; FAIR_NOTICE belongs to the group STALLS of part 1 and requires FAIR_ASSIGN of part 1; LOG_TENTS requires FAIR_PERMIT of part 1. The app joins the parts by their index and checks the plan as one.',
      ],
      variants: [
        {
          id: 'a',
          verdict: { kind: 'accepted' },
          files: [
            { name: 'plan.part1.yaml', yaml: part1 },
            { name: 'plan.part2.yaml', yaml: part2(2) },
          ],
          note: 'Both parts are uploaded together; their order does not matter.',
        },
        {
          id: 'b',
          verdict: { kind: 'rejected', code: 'part-count-mismatch' },
          files: [{ name: 'plan.part2.yaml', yaml: part2(3) }],
          with: ['plan.part1.yaml'],
          note: 'Fix: the footer counts the step entries written in its part (here 2): a wrong count means a cut file.',
        },
        { id: 'c', verdict: { kind: 'rejected', code: 'part-version-mixed' }, files: [{ name: 'plan.part2.yaml', yaml: part2(2, 1) }], with: ['plan.part1.yaml'], note: `Fix: every part is «format: ${FORMAT_VERSION}».` },
        { id: 'd', verdict: { kind: 'rejected', code: 'part-missing' }, files: [], with: ['plan.part1.yaml'], note: 'Fix: upload every part of the delivery together (here part 2 of 2 is missing).' },
      ],
    },
    {
      key: 'names',
      title: 'File names the app accepts',
      text: ['How the answer may be saved: any name that ends in .yaml or .yml (in any capitals) works, because what counts is the content; a last «.txt» added by a text editor is removed.'],
      variants: [
        {
          id: 'a',
          verdict: { kind: 'names' },
          files: [
            {
              name: 'names',
              yaml: [
                'tasks.yaml                      ✓ accepted',
                'plan.2027-03-01_09.00.yaml      ✓ accepted',
                'tasks.yml                       ✓ accepted',
                'tasks.yaml.txt                  ✓ accepted as tasks.yaml',
                'plan.part1.YAML.TXT             ✓ accepted as plan.part1.YAML',
                'tasks.docx                      ✗ refused (upload-extension)',
                'tasks.json                      ✗ refused (upload-extension)',
                'tasks.yaml + TASKS.yaml.txt     ✗ refused together (upload-name-collision)',
              ].join('\n'),
            },
          ],
          note: 'Several parts are uploaded together, each with its own name.',
        },
      ],
    },
    {
      key: 'references',
      title: 'References that do not exist and circles of requirements',
      text: ['Every key used in a requirement, a date, a goal or a group must exist in the plan, and requirements never go around in a circle.'],
      variants: [
        { id: 'a', verdict: { kind: 'accepted' }, files: one(refs('TRIP_FORM', '')), note: 'TRIP_GO requires a step that exists.' },
        { id: 'b', verdict: { kind: 'rejected', code: 'ref-unknown' }, files: one(refs('TRIP_VISA', '')), note: 'Fix: TRIP_VISA does not exist: use an existing key or add the step.' },
        { id: 'c', verdict: { kind: 'rejected', code: 'cycle' }, files: one(refs('TRIP_FORM', 'requires: TRIP_GO')), note: 'Fix: TRIP_FORM and TRIP_GO require each other; remove one requirement (to repeat, use retry or restarts).' },
      ],
    },
  ];
}
