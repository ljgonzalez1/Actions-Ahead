import { FILE_LIMITS, FORMAT_VERSION } from '@plan/config';
import type { ChangeItem } from '@plan/core';
import { describe, expect, it, vi } from 'vitest';
import {
  addYamlFiles,
  buildChangeRows,
  checkPartNames,
  computeVirtualWindow,
  countChangesByKind,
  createExitGuard,
  listAllChanges,
  moveActiveRow,
  preparePastedYaml,
  removeYamlFile,
  scrollToReveal,
  YAML_ACCEPT,
  type ExitTrigger,
} from '../../src/app/importer.ts';

/**
 * REQ_YAML_TXT, REQ_IMPORT_QA (UI part), REQ_CHANGES_EXTEND, REQ_UPLOAD_LEAVE: the rules the
 * importer dialogs draw, without a browser.
 */

const yaml = (name: string, text = `format: ${FORMAT_VERSION}\n`) => new File([text], name, { type: 'application/yaml' });
const sized = (name: string, size: number) => {
  const f = yaml(name, 'x');
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

describe('REQ_YAML_TXT · names chosen in the picker', () => {
  it('accepts .yaml, .yml and .yaml.txt, normalises only the final .txt and shows the result', () => {
    const r = addYamlFiles([], [yaml('tasks.yaml.txt'), yaml('other.YML'), yaml('PLAN.Part1.YAML.TXT')]);
    expect(r.problems).toEqual([]);
    expect(r.files.map((f) => [f.originalName, f.name, f.renamed])).toEqual([
      ['tasks.yaml.txt', 'tasks.yaml', true],
      ['other.YML', 'other.YML', false],
      ['PLAN.Part1.YAML.TXT', 'PLAN.Part1.YAML', true],
    ]);
  });

  it('quietly takes plain text saved with a notepad (read as YAML: the content decides), and refuses other extensions (the other files stay)', () => {
    const r = addYamlFiles([], [yaml('file.txt'), yaml('tasks.yaml'), yaml('plan.json'), yaml('.yaml.txt'), yaml('plan.docx')]);
    expect(r.files.map((f) => [f.originalName, f.name, f.renamed])).toEqual([
      ['file.txt', 'file.yaml', true],
      ['tasks.yaml', 'tasks.yaml', false],
    ]);
    expect(r.problems.map((p) => [p.code, p.params])).toEqual([
      ['upload-extension', { name: 'plan.json' }],
      ['upload-extension', { name: '.yaml.txt' }],
      ['upload-extension', { name: 'plan.docx' }],
    ]);
  });

  it('refuses a name that collides after normalising (also with a file already attached), never replacing it', () => {
    const first = addYamlFiles([], [yaml('tasks.yaml')]);
    const second = addYamlFiles(first.files, [yaml('TASKS.yaml.txt')]);
    expect(second.files).toHaveLength(1);
    expect(second.files[0]?.originalName).toBe('tasks.yaml');
    expect(second.problems).toEqual([{ code: 'upload-name-collision', params: { name: 'TASKS.yaml.txt', other: 'tasks.yaml' } }]);
    // Two in the same choice
    const both = addYamlFiles([], [yaml('plan.part1.yaml'), yaml('plan.part1.yaml.txt')]);
    expect(both.files).toHaveLength(1);
    expect(both.problems[0]?.code).toBe('upload-name-collision');
  });

  it('refuses an empty file', () => {
    expect(addYamlFiles([], [new File([], 'empty.yaml')]).problems).toEqual([{ code: 'file-empty', params: { name: 'empty.yaml' } }]);
  });

  it('keeps the bytes of the whole delivery within the limit: just below, exactly and one byte more', () => {
    const limit = 1000;
    expect(addYamlFiles([], [sized('a.yaml', 999)], limit).problems).toEqual([]);
    expect(addYamlFiles([], [sized('a.yaml', 1000)], limit).problems).toEqual([]);
    expect(addYamlFiles([], [sized('a.yaml', 1001)], limit).problems).toEqual([{ code: 'upload-too-large', params: { max: 1000, file: 'a.yaml' } }]);
    const one = addYamlFiles([], [sized('plan.part1.yaml', 600)], limit);
    const two = addYamlFiles(one.files, [sized('plan.part2.yaml', 401)], limit);
    expect(two.problems[0]?.code).toBe('upload-too-large');
    expect(addYamlFiles(one.files, [sized('plan.part2.yaml', 400)], limit).files).toHaveLength(2);
    expect(FILE_LIMITS.yamlBytes).toBe(67_108_864);
  });

  it('removes one file and lets the picker show .txt files (so tasks.yaml.txt or a notepad file can be chosen)', () => {
    const r = addYamlFiles([], [yaml('a.yaml'), yaml('b.yml')]);
    expect(removeYamlFile(r.files, 'a.yaml').map((f) => f.name)).toEqual(['b.yml']);
    expect(YAML_ACCEPT.split(',')).toEqual(expect.arrayContaining(['.yaml', '.yml', '.txt']));
  });

  it('orders the parts by their number and tells a missing part before sending', () => {
    const r = addYamlFiles([], [yaml('trip.part2.yaml.txt'), yaml('trip.part1.yaml')]);
    const ok = checkPartNames(r.files);
    expect(ok.ok && ok.order.map((f) => f.name)).toEqual(['trip.part1.yaml', 'trip.part2.yaml']);
    const gap = checkPartNames(addYamlFiles([], [yaml('trip.part1.yaml'), yaml('trip.part3.yaml')]).files);
    expect(gap.ok).toBe(false);
    expect(!gap.ok && gap.code).toBe('upload-parts');
    const mixed = checkPartNames(addYamlFiles([], [yaml('trip.part1.yaml'), yaml('other.part2.yaml')]).files);
    expect(!mixed.ok && mixed.code).toBe('upload-names');
  });
});

describe('REQ_DOC_SAVE_YAML · pasted text', () => {
  it('removes the Markdown fences an assistant adds, and says so', () => {
    const p = preparePastedYaml(`\`\`\`yaml\nformat: ${FORMAT_VERSION}\nplan:\n  title: Moving house\n\`\`\`\n`);
    expect(p.text).not.toContain('```');
    expect(p.text).toContain('title: Moving house');
    expect(p.notes.map((n) => n.kind)).toContain('fence');
    expect(p.blank).toBe(false);
    expect(p.sizeBytes).toBeGreaterThan(0);
  });

  it('treats empty text, comments and separators as nothing to send', () => {
    for (const t of ['', '   \n', '# only a comment\n---\n', '```\n```']) expect(preparePastedYaml(t).blank).toBe(true);
  });
});

const item = (kind: ChangeItem['kind'], code: ChangeItem['code'], params: Record<string, string | number> = {}): ChangeItem => ({ kind, target: 'step', code, params });

describe('REQ_CHANGES_EXTEND · the whole list of changes', () => {
  it('uses the complete list when the server sends it, else the summary without its «more» row', () => {
    const summary = { items: [item('create', 'step-new', { title: 'A' }), item('create', 'more', { count: 40 })] };
    expect(listAllChanges({ summary, changes: [item('create', 'step-new'), item('delete', 'step-deleted')] })).toMatchObject({ complete: true, items: [{ code: 'step-new' }, { code: 'step-deleted' }] });
    expect(listAllChanges({ summary })).toEqual({ items: [summary.items[0]], complete: false });
  });

  it('groups the changes of the same uid under one heading and keeps every change exactly once', () => {
    const items = [
      item('change', 'step-renamed', { uid: 'u1', from: 'Paint', to: 'Paint living room' }),
      item('create', 'step-new', { uid: 'u2', title: 'Buy a roller' }),
      item('change', 'step-moved', { uid: 'u1', title: 'Paint living room' }),
      item('info', 'plan-different'),
      item('change', 'step-date', { uid: 'u1', title: 'Paint living room' }),
    ];
    const rows = buildChangeRows(items);
    expect(rows.map((r) => (r.type === 'group' ? `G:${r.label}:${r.count}` : `${r.index}`))).toEqual(['G:Paint living room:3', '0', '2', '4', '1', '3']);
    const indexes = rows.flatMap((r) => (r.type === 'item' ? [r.index] : [])).sort();
    expect(indexes).toEqual([0, 1, 2, 3, 4]);
    expect(countChangesByKind(items)).toMatchObject({ change: 3, create: 1, info: 1, delete: 0 });
    // Filtered by kind: only those, still grouped
    const created = buildChangeRows(items, new Set(['create']));
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ type: 'item', index: 1, grouped: false });
  });

  it('reaches the last row of a long list when scrolled to the end (and the first at the top)', () => {
    const total = 25_000;
    const rowPx = 48;
    const viewportPx = 480;
    const top = computeVirtualWindow({ scrollTop: 0, viewportPx, rowPx, total, overscan: 2 });
    expect(top.start).toBe(0);
    expect(top.totalPx).toBe(total * rowPx);
    const end = computeVirtualWindow({ scrollTop: total * rowPx - viewportPx, viewportPx, rowPx, total, overscan: 2 });
    expect(end.end).toBe(total);
    // Beyond the end (a scroll that overshoots) still draws the last rows
    const over = computeVirtualWindow({ scrollTop: total * rowPx * 2, viewportPx, rowPx, total, overscan: 2 });
    expect(over.end).toBe(total);
    expect(over.start).toBeLessThan(total);
    // The rows drawn are few, whatever the total
    expect(end.end - end.start).toBeLessThan(20);
    expect(computeVirtualWindow({ scrollTop: 0, viewportPx, rowPx, total: 0 })).toEqual({ start: 0, end: 0, offsetPx: 0, totalPx: 0 });
  });

  it('scrolls only as much as needed to reveal a row', () => {
    const o = { scrollTop: 480, viewportPx: 480, rowPx: 48 };
    expect(scrollToReveal(10, o)).toBeNull();
    expect(scrollToReveal(9, o)).toBe(432);
    expect(scrollToReveal(19, o)).toBeNull();
    expect(scrollToReveal(20, o)).toBe(528);
  });

  it('moves the active row with the keyboard, stopping at both ends', () => {
    expect(moveActiveRow('ArrowDown', 0, 3, 10)).toBe(1);
    expect(moveActiveRow('ArrowDown', 2, 3, 10)).toBe(2);
    expect(moveActiveRow('ArrowUp', 0, 3, 10)).toBe(0);
    expect(moveActiveRow('End', 0, 3, 10)).toBe(2);
    expect(moveActiveRow('Home', 2, 3, 10)).toBe(0);
    expect(moveActiveRow('PageDown', 0, 100, 10)).toBe(10);
    expect(moveActiveRow('PageUp', 5, 100, 10)).toBe(0);
    expect(moveActiveRow('Enter', 0, 3, 10)).toBeNull();
    expect(moveActiveRow('ArrowDown', 0, 0, 10)).toBeNull();
  });
});

describe('REQ_UPLOAD_LEAVE · the guard of a create/update dialog', () => {
  const triggers: ExitTrigger[] = ['close-button', 'cancel', 'escape', 'backdrop', 'back'];

  it.each(triggers)('asks before closing with %s, even when nothing was written or attached', (trigger) => {
    const close = vi.fn();
    const g = createExitGuard({ close });
    expect(g.request(trigger)).toBe('asked');
    expect(g.state).toMatchObject({ asking: true, trigger });
    expect(close).not.toHaveBeenCalled();
  });

  it('asks once per attempt: another trigger while asking does nothing; staying keeps the dialog and the next attempt asks again', () => {
    const close = vi.fn();
    const changes: boolean[] = [];
    const g = createExitGuard({ close, onChange: (s) => changes.push(s.asking) });
    g.request('escape');
    expect(g.request('backdrop')).toBe('pending');
    expect(g.request('back')).toBe('pending');
    g.stay();
    expect(g.state.asking).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(g.request('close-button')).toBe('asked');
    g.leave();
    expect(close).toHaveBeenCalledTimes(1);
    expect(changes).toEqual([true, false, true, false]);
  });

  it('closes a completed flow without asking', () => {
    const close = vi.fn();
    const g = createExitGuard({ close });
    g.complete();
    expect(g.request('escape')).toBe('closed');
    expect(close).toHaveBeenCalledTimes(1);
    expect(g.state.asking).toBe(false);
  });
});

describe('REQ_CHANGES_EXTEND · a long list read by pages', () => {
  it('asks once per missing page, keeps the first items, and a failed page can be asked again', async () => {
    const { createPagedList } = await import('../../src/app/importer.ts');
    let fail = true;
    const load = vi.fn(async (offset: number, limit: number) => {
      if (offset === 200 && fail) throw new Error('offline');
      return { items: Array.from({ length: limit }, (_, i) => offset + i) };
    });
    const list = createPagedList<number>({ total: 250, first: [0, 1, 2], pageSize: 100, load });
    expect(list.get(2)).toBe(2);
    list.ensure(0, 3);
    expect(load).not.toHaveBeenCalled();
    list.ensure(95, 105);
    list.ensure(95, 105);
    await Promise.resolve();
    expect(load.mock.calls.map((c) => c[0])).toEqual([0, 100]);
    list.ensure(240, 250);
    await vi.waitFor(() => expect(list.failed()).toBe(true));
    expect(load).toHaveBeenLastCalledWith(200, 50);
    fail = false;
    list.retry();
    await vi.waitFor(() => expect(list.get(249)).toBe(249));
    expect(list.failed()).toBe(false);
    expect(list.version()).toBeGreaterThan(0);
  });
});
