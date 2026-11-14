import type { DocText } from './text/types.ts';

/**
 * B.19 of the document for assistants: the usual mistakes, one by one, each with a small example
 * that is right (✓) and, when it helps, the mistake itself (✗). The fragments are YAML written
 * with the words of the document's example (so their texts are in the person's language); keys
 * and fixed values are English, as always. Every ✓ loads without warnings and every ✗ is rejected,
 * warned about or read differently, as the app reads files (test/edge.test.ts checks each one, in
 * every language).
 */

export const EDGE_CASES = [
  'english',
  'blockStyle',
  'requiresMany',
  'requiresOption',
  'requiresDecided',
  'stateEvery',
  'stateConsistent',
  'stateDecision',
  'stateBranch',
  'stateAt',
  'stateBlocked',
  'goal',
  'keys',
  'uids',
  'dates',
  'relative',
  'range',
  'dueDeadline',
  'waitFields',
  'quotes',
  'notes',
  'cycle',
] as const;

export type EdgeCase = (typeof EDGE_CASES)[number];

export interface EdgeExample {
  key: EdgeCase;
  title: string;
  text: string;
  good: string;
  bad: string | null;
}

/** «…» stands for a uid: in a real file, 64 letters and digits between double quotes */
const U = '"…"';
/** A uid as it must look (never to be used: the document offers free ones in Part D) */
const SAMPLE_UID = 'Hq3ZpW8mXc1RtY6uLk2VbN9sDf4GjA7eQo5IwE0rTy8UiPz3XcVbNm1LkJh2Gf4D';

/** Only part of the name of an option (its last word): a different option, which the app rejects */
const part = (option: string): string => option.trim().split(/\s+/).pop() ?? option;

/** `t` gives the explanations (English in the document), `words` the texts of the fragments (the person's language) */
export function edgeExamples(t: DocText, words: DocText = t): EdgeExample[] {
  const e = words.example;
  const x = words.partB.edge;
  const step = (id: string, title: string, more: string[] = []) => [`  - uid: ${U}`, `    id: ${id}`, `    title: "${title}"`, ...more.map((m) => `    ${m}`)].join('\n');
  const fragments: Record<EdgeCase, { good: string; bad: string | null }> = {
    english: {
      good: ['type: decision', 'state: pending', 'requires: HOU_VISIT and LOAN_OK', 'priority: high'].join('\n'),
      bad: x.english.bad ?? null,
    },
    blockStyle: {
      good: step('HOU_SIGN', e.sign, [`requires: HOU_CHOOSE="${e.optionA}" and LOAN_OK`, 'state: pending']),
      bad: `  - { uid: ${U}, id: HOU_SIGN, title: ${e.sign}, requires: HOU_CHOOSE="${e.optionA}", LOAN_OK }`,
    },
    requiresMany: {
      good: ['requires: HOU_VISIT and LOAN_OK', 'requires: [HOU_VISIT, LOAN_OK]', 'requires: HOU_VISIT and (LOAN_OK or LOAN_WAIT)'].join('\n'),
      bad: ['requires: HOU_VISIT, LOAN_OK', 'requires: HOU_VISIT & LOAN_OK', 'requires: HOU_VISIT + LOAN_OK', `requires: ${e.visit}`].join('\n'),
    },
    requiresOption: {
      good: `requires: HOU_CHOOSE="${e.optionA}"`,
      bad: [`requires: HOU_CHOOSE="${part(e.optionA)}"`, `requires: "${e.optionA}"`, `requires: ${e.optionA}`].join('\n'),
    },
    requiresDecided: {
      good: step('HOU_TELL', x.requiresDecided.step, ['requires: HOU_CHOOSE', 'state: pending']),
      bad: null,
    },
    stateEvery: {
      good: [step('HOU_VISIT', e.visit, ['state: done']), step('HOU_SIGN', e.sign, ['requires: HOU_VISIT', 'state: pending']), step('HOU_MOVE', e.move, ['type: milestone', 'requires: HOU_SIGN'])].join('\n'),
      bad: [step('HOU_SIGN', e.sign, ['requires: HOU_VISIT']), step('HOU_MOVE', e.move, ['type: milestone', 'requires: HOU_SIGN', 'state: done'])].join('\n'),
    },
    stateConsistent: {
      good: [step('HOU_VISIT', e.visit, ['state: done']), step('HOU_SIGN', e.sign, ['requires: HOU_VISIT', 'state: done'])].join('\n'),
      bad: [step('HOU_VISIT', e.visit, ['state: pending']), step('HOU_SIGN', e.sign, ['requires: HOU_VISIT', 'state: done'])].join('\n'),
    },
    stateDecision: {
      good: [
        step('HOU_CHOOSE', e.choose, ['type: decision', `options: ["${e.optionA}", "${e.optionB}"]`, `state: "${e.optionA}"`]),
        '# ' + x.stateDecision.also,
        `    state: { choice: "${e.optionA}" }`,
        '    state: pending',
      ].join('\n'),
      bad: ['    state: done', `    state: "${part(e.optionA)}"`, '    state: { done: true }'].join('\n'),
    },
    stateBranch: {
      good: [
        step('HOU_CHOOSE', e.choose, ['type: decision', `options: ["${e.optionA}", "${e.optionB}"]`, `state: "${e.optionA}"`]),
        step('HOU_SIGN', e.sign, [`requires: HOU_CHOOSE="${e.optionA}"`, 'state: done']),
        step('HOU_MORE', e.visit, [`requires: HOU_CHOOSE="${e.optionB}"`, 'state: pending']),
      ].join('\n'),
      bad: step('HOU_MORE', e.visit, [`requires: HOU_CHOOSE="${e.optionB}"`, 'state: done']),
    },
    stateAt: {
      good: ['state: { done: true, at: 2026-01-15 }', 'state: { done: true, at: 2026-01-15 10:30 }', 'state: { at: 2026-01-15 }   # ' + x.stateAt.implied].join('\n'),
      bad: ['state: { done: false, at: 2026-01-15 }', 'state: { done: true, at: 2099-01-01 }', 'state: { done: true, at: 15/01/2026 }'].join('\n'),
    },
    stateBlocked: {
      good: [step('LOAN_APPLY', e.apply, [`blocked: "${x.stateBlocked.reason}"`, 'state: pending']), '# ' + x.stateBlocked.solved, step('LOAN_APPLY', e.apply, ['state: done'])].join('\n'),
      bad: step('LOAN_APPLY', e.apply, [`blocked: "${x.stateBlocked.reason}"`, 'state: done']),
    },
    goal: {
      good: ['- uid: ' + U, '  id: HOU', `  name: "${e.lineHouse}"`, '  goal: HOU_MOVE        # HOU_MOVE ' + x.goal.inLine, '  priority: normal', '  steps: …'].join('\n'),
      bad: ['  goal: LOAN_OK         # ' + x.goal.otherLine, '  goal: "' + e.move + '"   # ' + x.goal.notKey].join('\n'),
    },
    keys: {
      good: ['id: HOU_VISIT', 'id: HOU_VISIT_2', 'id: LOAN_OK'].join('\n'),
      bad: ['id: HOU-VISIT', 'id: HOU VISIT', 'id: HOU_VISIT      # ' + x.keys.twice, 'id: START          # ' + x.keys.start].join('\n'),
    },
    uids: {
      good: [`uid: "${SAMPLE_UID}"`, '# ' + x.uids.from].join('\n'),
      bad: ['uid: "abc123"', `uid: "${SAMPLE_UID.slice(0, -1)}"   # ${x.uids.short}`, '# ' + x.uids.twice].join('\n'),
    },
    dates: {
      good: ['date: 2027-03-10', 'date: 2027-03-10 15:30', 'not_before: 2027-03-01', 'due: 2027-03-31'].join('\n'),
      bad: ['date: 10/03/2027', 'date: 10 March 2027', 'date: 2027-03-10T15:30:00Z', 'date: 3pm', 'date: 2027-3-10'].join('\n'),
    },
    relative: {
      good: ['due: HOU_VISIT + 10 d', 'not_before: start + 2 w', 'date: HOU_SIGN.done + 3 bd', 'deadline: LOAN_APPLY.due - 1 d', 'due: today + 1 mo'].join('\n'),
      bad: ['due: HOU_VISIT + 10 days', 'due: + 10 d', 'due: HOU_VISIT + 1.5 d', 'due: now + 1 w', 'due: HOU_VISIT.finished + 2 d'].join('\n'),
    },
    range: {
      good: ['date: { from: 2027-04-03, to: 2027-04-07 }', 'date: { from: 2027-04-03 09:00, to: 2027-04-03 13:00 }'].join('\n'),
      bad: ['date: 2027-04-03 - 2027-04-07', 'date: [2027-04-03, 2027-04-07]', 'date: { from: 2027-04-07, to: 2027-04-03 }'].join('\n'),
    },
    dueDeadline: {
      good: ['due: 2027-03-15        # ' + x.dueDeadline.soft, 'deadline: 2027-03-20   # ' + x.dueDeadline.hard].join('\n'),
      bad: null,
    },
    waitFields: {
      good: step('LOAN_WAIT', e.wait, ['type: wait', 'requires: LOAN_APPLY', 'expected: { from: LOAN_APPLY.done + 5 bd, to: LOAN_APPLY.done + 10 bd }', 'auto_complete: LOAN_APPLY.done + 15 bd', 'state: pending']),
      bad: null,
    },
    quotes: {
      good: [`title: "${x.quotes.colon}"`, `title: "${x.quotes.inner}"`, `description: "${x.quotes.lines}"`].join('\n'),
      bad: [`title: ${x.quotes.colon}`, `title: "${x.quotes.innerBad}"`].join('\n'),
    },
    notes: {
      good: step('HOU_NOTE', x.notes.noteTitle, ['type: note', 'annotates: HOU_SIGN']),
      bad: step('HOU_NOTE', x.notes.noteTitle, ['type: note', 'requires: HOU_SIGN', 'state: done']),
    },
    cycle: {
      good: [step('EXM_TAKE', e.exam, ['requires: EXM_STUDY', 'state: pending']), step('EXM_RETRY', e.retry, ['requires: EXM_TAKE', 'restarts: EXM_STUDY', 'state: pending'])].join('\n'),
      bad: [step('EXM_STUDY', e.study, ['requires: EXM_TAKE']), step('EXM_TAKE', e.exam, ['requires: EXM_STUDY'])].join('\n'),
    },
  };
  return EDGE_CASES.map((key) => ({ key, title: t.partB.edge[key].title, text: t.partB.edge[key].text, good: fragments[key].good, bad: fragments[key].bad }));
}
