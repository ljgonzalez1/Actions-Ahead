import { loadPlanText } from '@plan/core/file';
import type { Words } from '../src/docs/text/types.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * Puts the fragments of B.24 (document for assistants) into a whole plan, as an assistant would,
 * so that what the document says about each one (✓ accepted, ✗ rejected or warned) is what the app
 * does. The plan uses the words of the document's own example, in its language.
 */

export const NOW = new Date(2026, 10, 7, 12, 0);

type Step = [id: string, yaml: string];

/** A step as the fragments write it (dash at 2 spaces, keys at 4), without uid */
const step = (id: string, ...keys: string[]): Step => [id, [`  - id: ${id}`, ...keys.map((k) => `    ${k}`)].join('\n')];

export interface Outcome {
  ok: boolean;
  errors: string[];
  warnings: string[];
  /** Titles, descriptions and dates of the steps as the app read them (by key) */
  texts: Record<string, { title: string; description: string | null; range: boolean }>;
}

export class Harness {
  private lines: Array<{ id: string; head: string[]; steps: Step[] }>;

  constructor(t: Words) {
    const e = t.example;
    this.lines = [
      {
        id: 'HOU',
        head: [`name: "${e.lineHouse}"`, 'goal: HOU_MOVE', 'priority: high'],
        steps: [
          step('HOU_VISIT', `title: "${e.visit}"`, 'date: 2026-09-30 10:00', 'state: { done: true, at: 2026-09-30 12:00 }'),
          step('HOU_CHOOSE', 'type: decision', `title: "${e.choose}"`, 'requires: HOU_VISIT', `options: ["${e.optionA}", "${e.optionB}"]`, 'state: pending'),
          step('HOU_X', 'title: "X"'),
          step('HOU_SIGN', `title: "${e.sign}"`, `requires: HOU_CHOOSE="${e.optionA}" and LOAN_OK`, 'state: pending'),
          step('HOU_MORE', `title: "${e.visit}"`, `requires: HOU_CHOOSE="${e.optionB}"`, 'state: pending'),
          step('HOU_KEYS', 'title: "K"', `requires: HOU_CHOOSE="${e.optionA}"`, 'state: pending'),
          step('HOU_MOVE', 'type: milestone', `title: "${e.move}"`, 'requires: HOU_SIGN'),
        ],
      },
      {
        id: 'LOAN',
        head: [`name: "${e.lineLoan}"`, 'goal: LOAN_OK', 'priority: normal'],
        steps: [
          step('LOAN_APPLY', `title: "${e.apply}"`, 'not_before: 2027-03-02', 'due: 2027-03-15', 'deadline: 2027-03-20', 'state: pending'),
          step('LOAN_WAIT', 'type: wait', `title: "${e.wait}"`, 'requires: LOAN_APPLY', 'state: pending'),
          step('LOAN_OK', 'type: milestone', `title: "${e.ok}"`, 'requires: LOAN_WAIT'),
        ],
      },
      {
        id: 'EXM',
        head: ['name: "EXM"', 'goal: EXM_PASS', 'priority: normal'],
        steps: [
          step('EXM_STUDY', `title: "${e.study}"`, 'state: pending'),
          step('EXM_TAKE', `title: "${e.exam}"`, 'requires: EXM_STUDY', 'state: pending'),
          step('EXM_PASS', 'type: milestone', 'title: "OK"', 'requires: EXM_TAKE'),
        ],
      },
    ];
  }

  /** Steps of a fragment («  - uid: "…"» blocks) replace the steps with the same key, or are added to their line */
  steps(fragment: string): this {
    const chunks = fragment
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n')
      .split(/\n(?=  - )/);
    for (const chunk of chunks) {
      const text = chunk.replace(/^  - uid: "…"\n    /, '  - ').replace(/^  - \{ uid: "…", /, '  - { ');
      const id = /id: ([A-Z0-9_]+)/.exec(text)?.[1];
      if (!id) throw new Error(`no key in ${chunk}`);
      const line = this.lines.find((l) => l.steps.some(([s]) => s === id)) ?? this.lines.find((l) => id.startsWith(`${l.id}_`));
      if (!line) throw new Error(`no line for ${id}`);
      const at = line.steps.findIndex(([s]) => s === id);
      if (at >= 0) line.steps[at] = [id, text];
      else line.steps.push([id, text]);
    }
    return this;
  }

  /** Keys added to (or replacing the same key of) a step */
  keys(id: string, ...keys: string[]): this {
    for (const line of this.lines) {
      const at = line.steps.findIndex(([s]) => s === id);
      const found = line.steps[at];
      if (at < 0 || !found) continue;
      let rows = found[1].split('\n');
      for (const k of keys) {
        const name = k.trim().split(':')[0] ?? '';
        const row = `    ${k.trim()}`;
        const i = rows.findIndex((r, n) => n > 0 && r.trimStart().startsWith(`${name}:`));
        if (name === 'id') rows[0] = `  - ${k.trim()}`;
        else if (i >= 0) rows[i] = row;
        else rows = [...rows, row];
      }
      line.steps[at] = [id, rows.join('\n')];
      return this;
    }
    throw new Error(`no step ${id}`);
  }

  /** A key of the head of a line (goal, priority…) */
  head(lineId: string, key: string): this {
    const line = this.lines.find((l) => l.id === lineId);
    if (!line) throw new Error(`no line ${lineId}`);
    const name = key.split(':')[0] ?? '';
    line.head = line.head.map((h) => (h.startsWith(`${name}:`) ? key : h));
    return this;
  }

  yaml(): string {
    const body = this.lines.map((l) => [`  - id: ${l.id}`, ...l.head.map((h) => `    ${h}`), '    steps:', ...l.steps.map(([, s]) => s.replace(/^/gm, '    '))].join('\n'));
    return `format: ${FORMAT_VERSION}\nplan:\n  title: "T"\n  start: 2026-01-01\nlines:\n${body.join('\n')}\n`;
  }

  load(): Outcome {
    const r = loadPlanText(this.yaml(), { now: NOW });
    const texts: Outcome['texts'] = {};
    for (const [id, n] of Object.entries(r.plan?.nodes ?? {})) texts[id] = { title: n.title, description: n.description ?? null, range: !!n.timing.dateEnd };
    return {
      ok: r.ok,
      errors: r.issues.filter((i) => i.severity === 'error' || i.severity === 'fatal').map((i) => i.code),
      warnings: r.issues.filter((i) => i.severity === 'warning').map((i) => i.code),
      texts,
    };
  }
}
