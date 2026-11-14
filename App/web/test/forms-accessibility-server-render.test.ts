import { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Test the real React components and accessible HTML, without jsdom or a browser.
vi.mock('../src/views/ui/Icon.tsx', () => ({ Icon: ({ name }: { name: string }) => name }));
import { IconButton } from '../src/views/ui/IconButton.tsx';
import { TextField, TextArea, SelectField, Switch, Segmented, Section } from '../src/views/ui/Field.tsx';
import { Folder } from '../src/views/ui/Folder.tsx';
const render = (element: ReactElement) => renderToStaticMarkup(element);
const change = () => undefined;

describe('accessible controls render real HTML with the correct semantics', () => {
  it('icon button has an accessible name and a safe default type', () => {
    const html = render(h(IconButton, { icon: 'close', label: 'Close editor' }));
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="Close editor"');
    expect(html).toContain('title="Close editor"');
    expect(html).not.toContain('badge-count');
  });
  it('icon button shows an exact count up to 99 and caps larger counts', () => {
    expect(render(h(IconButton, { icon: 'close', label: 'Alerts', badge: 1 }))).toContain('>1</span>');
    expect(render(h(IconButton, { icon: 'close', label: 'Alerts', badge: 99 }))).toContain('>99</span>');
    expect(render(h(IconButton, { icon: 'close', label: 'Alerts', badge: 100 }))).toContain('>99+</span>');
    expect(render(h(IconButton, { icon: 'close', label: 'Alerts', badge: 0 }))).not.toContain('badge-count');
  });
  it('tone modifiers do not affect the accessible name', () => {
    for (const tone of ['default', 'filled', 'tonal'] as const) {
      const html = render(h(IconButton, { icon: 'close', label: 'Exit', tone }));
      expect(html).toContain('aria-label="Exit"');
      if (tone !== 'default') expect(html).toContain(`icon-btn-${tone}`);
    }
  });
  it('text fields link their labels and hints to the input', () => {
    const html = render(h(TextField, { label: 'Account name', hint: 'Public name', value: 'Ana', onChange: change }));
    const id = html.match(/<label for="([^"]+)"/)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`id="${id}"`);
    expect(html).toContain(`aria-describedby="${id}-hint"`);
    expect(html).toContain(`id="${id}-hint"`);
    expect(html).toContain('value="Ana"');
  });
  it('validation errors replace hints and set aria-invalid', () => {
    const html = render(h(TextField, { label: 'Email', value: 'invalid', error: 'Invalid address', hint: 'Enter email', onChange: change, required: true }));
    const id = html.match(/<label for="([^"]+)"/)?.[1];
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain(`aria-describedby="${id}-error"`);
    expect(html).toContain('role="alert"');
    expect(html).toContain('Invalid address');
    expect(html).not.toContain('Enter email');
    expect(html).toContain('required=""');
  });
  it('text fields render non-text types and disabled properties without changing value', () => {
    const html = render(h(TextField, { label: 'Date', type: 'date', value: '2026-11-13', onChange: change, disabled: true, autoFocus: true }));
    expect(html).toContain('type="date"');
    expect(html).toContain('value="2026-11-13"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('data-autofocus=""');
  });
  it('text area preserves multiline content and links an error to an alert', () => {
    const html = render(h(TextArea, { label: 'Details', value: 'A\nB', rows: 5, error: 'Required', onChange: change }));
    expect(html).toContain('rows="5"');
    expect(html).toContain('A\nB');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('role="alert"');
  });
  it('select fields represent disabled choices and the current selection', () => {
    const html = render(h(SelectField, {
      label: 'Mode', value: 'safe', onChange: change,
      options: [{ value: 'safe', label: 'Safe' }, { value: 'unsafe', label: 'Unsafe', disabled: true }],
    }));
    expect(html).toContain('<select');
    expect(html).toMatch(/<option[^>]*value="safe"[^>]*selected=""/);
    expect(html).toContain('Unsafe');
    expect(html).toContain('disabled=""');
  });
  it('switch reports actual checked state, not a CSS-only state', () => {
    expect(render(h(Switch, { label: 'Remember me', checked: true, onChange: change }))).toContain('aria-checked="true"');
    expect(render(h(Switch, { label: 'Remember me', checked: false, onChange: change, disabled: true }))).toContain('aria-checked="false"');
  });
  it('switch connects supplementary help text to the control', () => {
    const html = render(h(Switch, { label: 'Offline', hint: 'Caches user files', checked: false, onChange: change }));
    expect(html).toContain('aria-describedby=');
    expect(html).toContain('Caches user files');
  });
  it('segmented buttons mark the selected option as a radio', () => {
    const html = render(h(Segmented, { label: 'View', value: 'compact', onChange: change,
      options: [{ value: 'compact', label: 'Compact' }, { value: 'expanded', label: 'Expanded' }],
    }));
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="View"');
    expect((html.match(/aria-checked="true"/g) ?? [])).toHaveLength(1);
    expect((html.match(/aria-checked="false"/g) ?? [])).toHaveLength(1);
  });
  it('icons-only segment buttons retain accessible labels', () => {
    const html = render(h(Segmented, { label: 'View', value: 'compact', onChange: change, iconsOnly: true,
      options: [{ value: 'compact', label: 'Compact', icon: 'close' }],
    }));
    expect(html).toContain('aria-label="Compact"');
    expect(html).toContain('title="Compact"');
  });
  it('form section gives its heading a reachable id', () => {
    const html = render(h(Section, { title: 'Permissions', id: 'perms', children: h('p', null, 'Hello') }));
    expect(html).toContain('aria-labelledby="perms"');
    expect(html).toContain('<h3 id="perms"');
    expect(html).toContain('Hello');
  });
  it('folders expose expanded state and inert collapsed contents', () => {
    const closed = render(h(Folder, { title: 'Advanced', icon: 'folder', open: false, onToggle: change, children: 'Hidden fields' }));
    const opened = render(h(Folder, { title: 'Advanced', icon: 'folder', open: true, onToggle: change, children: 'Visible fields' }));
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).toContain('inert=""');
    expect(opened).toContain('aria-expanded="true"');
    expect(opened).not.toContain('inert=""');
    expect(opened).toContain('folder-open');
    expect(opened).toContain('role="region"');
    expect(opened).toContain('aria-label="Advanced"');
  });
});
