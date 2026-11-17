import { LOCALES } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { localeSync } from '../src/all.ts';

/**
 * The instructions of the guided practice name the real buttons and fields of the interface, in every
 * language (so a renamed button cannot leave the practice pointing at something that is not there),
 * and the tour step about AI assistants says how to save a text answer without advertising «.txt».
 */

describe.each(LOCALES.map((l) => l.code))('the practice in %s', (code) => {
  const m = localeSync(code).m;
  const x = m.areas.practice;

  it('names the buttons and fields the person uses', () => {
    expect(x.stages.line1.body).toContain(m.nav.add);
    expect(x.stages.line1.body).toContain(m.wizard.newLine);
    expect(x.stages.line1.body).toContain(m.wizard.lineName);
    expect(x.stages.a.body).toContain(m.wizard.newStep);
    expect(x.stages.a.body).toContain(m.wizard.kinds.task);
    expect(x.stages.a.body).toContain(m.diagram.start);
    expect(x.stages.b.body).toContain(m.wizard.questions.links);
    expect(x.stages.d.body).toContain(m.wizard.goalQuestion);
    expect(x.stages.cross.body).toContain(m.editor.editStep);
    for (const label of [m.editor.notBefore, m.editor.dateRelative, m.editor.fields.done, m.editor.units.h, m.editor.deadline]) expect(x.stages.window.body).toContain(label);
    expect(x.stages.week.body).toContain(m.editor.deadline);
    expect(x.stages.week.body).toContain(m.editor.dateDay);
    expect(x.hints['soft-deadline']).toContain(m.editor.due);
    expect(x.hints['not-task']).toContain(m.wizard.kindQuestion);
  });

  it('uses the suggested names in its instructions, and says where to repeat it', () => {
    for (const k of ['line1', 'a', 'b', 'c', 'd', 'line2', 'e', 'f', 'g'] as const) expect(JSON.stringify(x.stages)).toContain(x.names[k]);
    for (const text of [x.done.again, x.leaveBody, m.tutorial.steps.practice.body]) {
      expect(text).toContain(m.nav.settings);
      expect(text).toContain(m.settings.folders.about);
    }
  });

  it('the AI step names assistants that hand back files and how to save text as .yaml (not .txt)', () => {
    const ai = m.tutorial.steps.ai;
    const all = [ai.body, ...ai.points].join(' ');
    for (const name of ['Claude', 'ChatGPT', 'Gemini', '.yaml', '.yml', 'plan.yaml']) expect(all).toContain(name);
    expect(all).not.toContain('.txt');
  });
});
