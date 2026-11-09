import { edgeExamples, type EdgeCase } from '../src/docs/edge.ts';
import type { DocText } from '../src/docs/text/types.ts';
import { Harness, type Outcome } from './edge.harness.ts';

/**
 * Every claim of B.19, as a plan to load and what the app must answer:
 *   clean  accepted without warnings (what a ✓ example promises)
 *   error  rejected (a ✗ example)
 *   warn   accepted with a warning that names the problem (a ✗ example of progress)
 *   lost   accepted, but what the person meant is not what the app keeps (a ✗ example that loses information)
 */

export type Expect = { kind: 'clean' } | { kind: 'error' } | { kind: 'warn'; code: string } | { kind: 'lost'; check: (o: Outcome) => boolean };

export interface Claim {
  key: EdgeCase;
  mark: '✓' | '✗';
  fragment: string;
  expect: Expect;
  run: () => Outcome;
}

const clean: Expect = { kind: 'clean' };
const error: Expect = { kind: 'error' };
const warn = (code: string): Expect => ({ kind: 'warn', code });

/** The rows of a fragment that are not comments, without their trailing comment */
const rows = (fragment: string): string[] =>
  fragment
    .split('\n')
    .filter((l) => l.trim() && !l.trim().startsWith('#'))
    .map((l) => l.replace(/\s+#.*$/, '').trim());

export function claims(t: DocText): Claim[] {
  const x = Object.fromEntries(edgeExamples(t).map((c) => [c.key, c])) as Record<EdgeCase, ReturnType<typeof edgeExamples>[number]>;
  const h = () => new Harness(t);
  const out: Claim[] = [];
  const add = (key: EdgeCase, mark: '✓' | '✗', fragment: string, expect: Expect, run: () => Outcome) => out.push({ key, mark, fragment, expect, run });
  const bad = (key: EdgeCase): string => x[key].bad ?? '';

  // Keys and fixed values in another language: every row, on a step
  for (const r of rows(bad('english'))) add('english', '✗', r, error, () => h().keys('HOU_X', r).load());
  add('english', '✓', x.english.good, clean, () => h().keys('HOU_X', 'requires: HOU_VISIT and LOAN_OK', 'state: pending').head('HOU', 'priority: high').load());

  add('blockStyle', '✓', x.blockStyle.good, clean, () => h().steps(x.blockStyle.good).load());
  add('blockStyle', '✗', bad('blockStyle'), error, () => h().steps(bad('blockStyle')).load());

  for (const r of rows(x.requiresMany.good)) add('requiresMany', '✓', r, clean, () => h().keys('HOU_X', r).load());
  for (const r of rows(bad('requiresMany'))) add('requiresMany', '✗', r, error, () => h().keys('HOU_X', r).load());

  for (const r of rows(x.requiresOption.good)) add('requiresOption', '✓', r, clean, () => h().keys('HOU_X', r).load());
  for (const r of rows(bad('requiresOption'))) add('requiresOption', '✗', r, error, () => h().keys('HOU_X', r).load());

  add('requiresDecided', '✓', x.requiresDecided.good, clean, () => h().steps(x.requiresDecided.good).load());

  add('stateEvery', '✓', x.stateEvery.good, clean, () => h().steps(x.stateEvery.good).load());
  // A milestone marked as done: the mark is not kept (it completes by itself when its requirements are done)
  add('stateEvery', '✗', bad('stateEvery'), warn('state-ignored'), () => h().steps(bad('stateEvery')).load());

  add('stateConsistent', '✓', x.stateConsistent.good, clean, () => h().steps(x.stateConsistent.good).load());
  add('stateConsistent', '✗', bad('stateConsistent'), warn('progress-early'), () => h().steps(bad('stateConsistent')).load());

  const [decisionGood = ''] = x.stateDecision.good.split('\n# ');
  add('stateDecision', '✓', decisionGood, clean, () => h().steps(decisionGood).load());
  for (const r of rows(x.stateDecision.good).filter((l) => l.startsWith('state:'))) add('stateDecision', '✓', r, clean, () => h().keys('HOU_CHOOSE', r).load());
  // «done» is not a choice; an option that does not exist is not applied
  const [decDone = '', decPart = '', decObject = ''] = rows(bad('stateDecision'));
  add('stateDecision', '✗', decDone, error, () => h().keys('HOU_CHOOSE', decDone).load());
  add('stateDecision', '✗', decPart, warn('state-invalid'), () => h().keys('HOU_CHOOSE', decPart).load());
  add('stateDecision', '✗', decObject, error, () => h().keys('HOU_CHOOSE', decObject).load());

  add('stateBranch', '✓', x.stateBranch.good, clean, () => h().steps(x.stateBranch.good).load());
  add('stateBranch', '✗', bad('stateBranch'), warn('progress-branch'), () => h().steps(x.stateBranch.good).steps(bad('stateBranch')).load());

  for (const r of rows(x.stateAt.good)) add('stateAt', '✓', r, clean, () => h().keys('HOU_X', r).load());
  const [atPending = '', atFuture = '', atFormat = ''] = rows(bad('stateAt'));
  add('stateAt', '✗', atPending, warn('progress-at-pending'), () => h().keys('HOU_X', atPending).load());
  add('stateAt', '✗', atFuture, warn('progress-future'), () => h().keys('HOU_X', atFuture).load());
  add('stateAt', '✗', atFormat, error, () => h().keys('HOU_X', atFormat).load());

  const [blockedGood = '', solvedGood = ''] = x.stateBlocked.good.split(/\n# [^\n]*\n/);
  add('stateBlocked', '✓', blockedGood, clean, () => h().steps(blockedGood).load());
  add('stateBlocked', '✓', solvedGood, clean, () => h().steps(solvedGood).load());
  add('stateBlocked', '✗', bad('stateBlocked'), warn('progress-blocked'), () => h().steps(bad('stateBlocked')).load());

  const goalRow = rows(x.goal.good).find((l) => l.startsWith('goal:')) ?? '';
  add('goal', '✓', goalRow, clean, () => h().head('HOU', goalRow).load());
  const [goalOther = '', goalTitle = ''] = rows(bad('goal'));
  add('goal', '✗', goalOther, warn('goal-other-line'), () => h().head('HOU', goalOther).load());
  add('goal', '✗', goalTitle, error, () => h().head('HOU', goalTitle).load());

  for (const r of rows(x.keys.good).filter((l) => !['id: HOU_VISIT', 'id: LOAN_OK'].includes(l))) add('keys', '✓', r, clean, () => h().keys('HOU_X', r).load());
  // Keys with other characters are changed (and so is every reference to them); a repeated key is refused
  const [keyDash = '', keySpace = '', keyTwice = '', keyStart = ''] = rows(bad('keys'));
  add('keys', '✗', keyDash, warn('id-fixed'), () => h().keys('HOU_VISIT', keyDash).load());
  add('keys', '✗', keySpace, warn('id-fixed'), () => h().keys('HOU_VISIT', keySpace).load());
  add('keys', '✗', keyTwice, error, () => h().keys('HOU_X', keyTwice).load());
  add('keys', '✗', keyStart, warn('id-reserved'), () => h().keys('HOU_X', keyStart).load());

  for (const r of rows(x.uids.good)) add('uids', '✓', r, clean, () => h().keys('HOU_X', r).load());
  // A uid that is not valid, or that another element has, is replaced by a new one (for an element that
  // already existed, its progress and files are lost)
  const [uidShort = '', uidMissing = ''] = rows(bad('uids'));
  const [uidGood = ''] = rows(x.uids.good);
  add('uids', '✗', uidShort, warn('uid-invalid'), () => h().keys('HOU_X', uidShort).load());
  add('uids', '✗', uidMissing, warn('uid-invalid'), () => h().keys('HOU_X', uidMissing).load());
  add('uids', '✗', x.uids.bad?.split('\n').at(-1) ?? '', warn('uid-duplicate'), () => h().keys('HOU_X', uidGood).keys('HOU_MORE', uidGood).load());

  for (const r of rows(x.dates.good)) add('dates', '✓', r, clean, () => h().keys('HOU_X', r).load());
  for (const r of rows(bad('dates'))) add('dates', '✗', r, error, () => h().keys('HOU_X', r).load());

  for (const r of rows(x.relative.good)) add('relative', '✓', r, clean, () => h().keys('HOU_X', 'requires: HOU_SIGN', r).load());
  for (const r of rows(bad('relative'))) add('relative', '✗', r, error, () => h().keys('HOU_X', r).load());

  for (const r of rows(x.range.good)) add('range', '✓', r, clean, () => h().keys('HOU_X', r).load());
  // A list of dates is «the first that exists», not a range
  const [rangeMinus = '', rangeList = '', rangeBackwards = ''] = rows(bad('range'));
  add('range', '✗', rangeMinus, error, () => h().keys('HOU_X', rangeMinus).load());
  add('range', '✗', rangeList, { kind: 'lost', check: (o) => o.ok && o.texts.HOU_X?.range === false }, () => h().keys('HOU_X', rangeList).load());
  add('range', '✗', rangeBackwards, error, () => h().keys('HOU_X', rangeBackwards).load());

  add('dueDeadline', '✓', x.dueDeadline.good, clean, () => h().keys('HOU_X', ...rows(x.dueDeadline.good)).load());

  add('waitFields', '✓', x.waitFields.good, clean, () => h().steps(x.waitFields.good).load());

  const [colon = '', inner = '', lines = ''] = rows(x.quotes.good);
  const q = t.partB.edge.quotes;
  const unescape = (s: string) => s.replace(/\\"/g, '"').replace(/\\n/g, '\n');
  add('quotes', '✓', colon, { kind: 'lost', check: (o) => o.ok && o.texts.HOU_X?.title === q.colon }, () => h().keys('HOU_X', colon).load());
  add('quotes', '✓', inner, { kind: 'lost', check: (o) => o.ok && o.texts.HOU_X?.title === unescape(q.inner) }, () => h().keys('HOU_X', inner).load());
  add('quotes', '✓', lines, { kind: 'lost', check: (o) => o.ok && o.texts.HOU_X?.description === unescape(q.lines) }, () => h().keys('HOU_X', lines).load());
  for (const r of rows(bad('quotes'))) add('quotes', '✗', r, error, () => h().keys('HOU_X', r).load());

  add('notes', '✓', x.notes.good, clean, () => h().steps(x.notes.good).load());
  // «requires» on a note is dropped (a note never waits for anything) and its «state» ignored
  add('notes', '✗', bad('notes'), warn('value-dropped'), () => h().steps(bad('notes')).load());

  add('cycle', '✓', x.cycle.good, clean, () => h().steps(x.cycle.good).load());
  add('cycle', '✗', bad('cycle'), error, () => h().steps(bad('cycle')).load());
  return out;
}

/** Whether an outcome is what the claim says */
export function holds(c: Claim, o: Outcome): boolean {
  switch (c.expect.kind) {
    case 'clean':
      return o.ok && o.errors.length === 0 && o.warnings.length === 0;
    case 'error':
      return !o.ok && o.errors.length > 0;
    case 'warn':
      return o.ok && o.warnings.includes(c.expect.code);
    case 'lost':
      return c.expect.check(o);
  }
}
