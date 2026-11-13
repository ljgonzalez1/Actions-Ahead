// @vitest-environment jsdom
import { APP_VERSION, ERRORS } from '@plan/config';
import { act, createElement, type ComponentProps } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMatchMedia, loadLanguage, mount, type Mounted } from './dom.ts';

/**
 * Errors nobody caught, in layers: the console always; a report to the API; the notice of the app
 * with its technical details; the raw message when the app cannot show it; the static error page
 * when the site cannot go on (or nothing else works). The error boundaries show the details too.
 */

type Errors = typeof import('../../src/app/errors.ts');
let errors: Errors;
let store: typeof import('../../src/app/store.ts');
let view: Mounted | null = null;
const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

interface Sent {
  url: string;
  body: Record<string, string>;
}
let sent: Sent[] = [];

/** The API answers the reports with a reference */
function serverAnswers(ref = 'req-77'): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/client-errors')) sent.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, string> });
      return new Response(JSON.stringify({ ref }), { status: 202, headers: { 'content-type': 'application/json' } });
    }),
  );
}

const flushReports = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

/** The app on the screen (something rendered inside #root), or not */
function appRendered(on: boolean): void {
  let root = document.getElementById('root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
  }
  root.replaceChildren();
  if (on) root.appendChild(document.createElement('div'));
}

beforeAll(async () => {
  installMatchMedia();
  errors = await import('../../src/app/errors.ts');
  store = await import('../../src/app/store.ts');
});

beforeEach(() => {
  errors.resetErrorsForTests();
  sent = [];
  consoleError.mockClear();
  serverAnswers();
  document.querySelectorAll('.raw-error-notice, .fatal-error-page').forEach((n) => n.remove());
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

describe('before the language is loaded', () => {
  it('an error with nothing on the screen goes to the console, the server and a plain notice with the raw message', async () => {
    appRendered(false);
    errors.reportError(new TypeError('cannot read the plan'), 'global');
    expect(consoleError).toHaveBeenCalled();
    expect(String(consoleError.mock.calls[0]?.[0])).toContain('TypeError: cannot read the plan');
    const notice = document.querySelector('.raw-error-notice');
    expect(notice?.textContent).toContain('TypeError: cannot read the plan');
    expect(notice?.getAttribute('role')).toBe('alert');
    await flushReports();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ name: 'TypeError', message: 'cannot read the plan', scope: 'global', version: APP_VERSION, build: 'test' });
  });

  it('the error page speaks English when no language could be loaded', () => {
    const done = vi.fn();
    (window as unknown as { __splash?: { done: () => void } }).__splash = { done };
    errors.showFatalPage(new Error('the language files are gone'));
    const page = document.querySelector('.fatal-error-page');
    expect(page?.querySelector('h1')?.textContent).toBe('Action Plan could not go on');
    expect(page?.querySelector('pre')?.textContent).toContain('Error: the language files are gone');
    expect([...(page?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).toEqual(['Reload', 'Reload everything', 'Copy']);
    expect(done).toHaveBeenCalled();
    expect(document.title).toBe('Action Plan could not go on');
  });
});

describe('with the language', () => {
  let i18n: Awaited<ReturnType<typeof loadLanguage>>;
  beforeAll(async () => {
    i18n = await loadLanguage('en_US');
  });
  beforeEach(() => {
    serverAnswers();
    store.update({ snack: null, dialog: null });
  });

  it('shows the notice of the app; «Details» opens the technical text with the reference of the server', async () => {
    appRendered(true);
    const e = new RangeError('the zoom went too far');
    errors.reportError(e, 'global');
    const snack = store.getState().snack;
    expect(snack?.message).toBe(i18n.t().crash.snack);
    expect(snack?.tone).toBe('error');
    expect(snack?.action?.label).toBe(i18n.t().common.details);
    await flushReports();
    snack?.action?.run();
    const dialog = store.getState().dialog;
    expect(dialog?.kind).toBe('error');
    if (dialog?.kind !== 'error') throw new Error('no error dialog');
    expect(dialog.title).toBe(i18n.t().crash.title);
    expect(dialog.hint).toBe(i18n.t().crash.hint);
    expect(dialog.error.message).toBe('RangeError: the zoom went too far');
    expect(dialog.error.detail).toContain('Reference: req-77');
    expect(dialog.error.detail).toContain(`Action Plan ${APP_VERSION}, build test`);
    expect(dialog.error.detail).toContain('Where: global');
    expect(dialog.error.detail).toContain('Stack:');
  });

  it('the same error is shown and reported once; a burst never floods the screen or the server', async () => {
    appRendered(true);
    errors.reportError(new Error('again and again'), 'promise');
    store.update({ snack: null });
    errors.reportError(new Error('again and again'), 'promise');
    expect(store.getState().snack).toBeNull();
    expect(consoleError).toHaveBeenCalledTimes(2);
    for (let i = 0; i < ERRORS.reportsPerPage + 5; i++) errors.reportError(new Error(`different ${i}`), 'promise');
    await flushReports();
    expect(sent.length).toBe(ERRORS.reportsPerPage);
  });

  it('a start that failed before anything was drawn shows the error page in the language, with its details', async () => {
    appRendered(false);
    errors.reportError(new Error('the session could not be read'), 'start', { scope: 'start' });
    const page = document.querySelector('.fatal-error-page');
    const m = i18n.t().crash;
    expect(page?.querySelector('h1')?.textContent).toBe(m.fatalTitle);
    expect(page?.textContent).toContain(m.fatalBody);
    expect(page?.querySelector('summary')?.textContent).toBe(m.fatalDetails);
    expect(page?.querySelector('pre')?.textContent).toContain('Error: the session could not be read');
    expect(page?.querySelector('pre')?.textContent).toContain('Where: start');
    await flushReports();
    expect(sent[0]?.body.scope).toBe('start');
    // Nothing else is drawn on top of the error page
    errors.reportError(new Error('a later one'), 'global');
    expect(document.querySelector('.raw-error-notice')).toBeNull();
  });

  it('a failure above every boundary (scope fatal) always ends in the error page', () => {
    appRendered(true);
    errors.reportError(new Error('the outermost panel failed'), 'react', { scope: 'fatal', componentStack: '\n    at App\n    at Root' });
    const pre = document.querySelector('.fatal-error-page pre')?.textContent ?? '';
    expect(pre).toContain('Where: fatal (react)');
    expect(pre).toContain('Components:');
    expect(pre).toContain('at App');
  });

  it('the developer text keeps the page without its query string and describes anything that was thrown', () => {
    history.replaceState(null, '', '/plan?token=secret-123');
    const text = errors.developerText({ name: 'Error', message: 'x', stack: 'Error: x\n    at a (main.js:1:2)\n    at b (main.js:3:4)', scope: 'area', where: 'diagram', componentStack: '', at: '2026-11-13T00:00:00.000Z', ref: null });
    expect(text).toContain('Page: /plan');
    expect(text).not.toContain('secret-123');
    expect(text).toContain('Where: area (diagram)');
    expect(text.split('\n').filter((l) => l.trim().startsWith('at '))).toHaveLength(2);
    expect(errors.describeError('just text')).toEqual({ name: 'Error', message: 'just text', stack: '' });
    expect(errors.describeError({ a: 1 }).message).toBe('{"a":1}');
    expect(errors.describeError(undefined).message).toBe('undefined');
    history.replaceState(null, '', '/');
  });

  it('the handlers of the page report errors and rejections, except requests that failed (they have their own message)', async () => {
    appRendered(true);
    errors.installErrorHandlers();
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('a handler threw'), message: 'a handler threw' }));
    expect(store.getState().snack?.message).toBe(i18n.t().crash.snack);
    store.update({ snack: null });
    errors.resetErrorsForTests();
    const rejection = new Event('unhandledrejection') as Event & { reason: unknown };
    rejection.reason = { code: 'network', status: 0 };
    window.dispatchEvent(rejection);
    expect(store.getState().snack).toBeNull();
    // An image that failed has no error object: not ours
    window.dispatchEvent(new ErrorEvent('error', { message: 'img' }));
    expect(store.getState().snack).toBeNull();
    await flushReports();
    expect(sent.map((s) => s.body.scope)).toEqual(['global']);
  });

  describe('the error boundaries', () => {
    function Broken(): never {
      throw new Error('the board could not draw a card');
    }

    it('a part of the screen shows its panel with the technical details, and «Try again» draws it again', async () => {
      appRendered(true);
      const { ErrorBoundary } = await import('../../src/views/ui/ErrorBoundary.tsx');
      let fail = true;
      function Maybe() {
        if (fail) Broken();
        return createElement('p', { className: 'fine' }, 'All good');
      }
      view = await mount(createElement(ErrorBoundary, { scope: 'area' } as ComponentProps<typeof ErrorBoundary>, createElement(Maybe)));
      const m = i18n.t();
      const panel = view.container.querySelector('[role="alert"]');
      expect(panel?.querySelector('h2')?.textContent).toBe(m.crash.title);
      expect(panel?.querySelector('summary')?.textContent).toBe(m.crash.fatalDetails);
      const details = panel?.querySelector('.crash-details pre')?.textContent ?? '';
      expect(details).toContain('Error: the board could not draw a card');
      expect(details).toContain('Where: area');
      expect(details).toContain('Components:');
      await flushReports();
      expect(sent.at(-1)?.body).toMatchObject({ scope: 'area', message: 'the board could not draw a card' });
      fail = false;
      const retry = [...view.container.querySelectorAll('button')].find((b) => b.textContent?.includes(m.common.retry));
      await act(async () => retry?.click());
      expect(view.container.querySelector('.fine')?.textContent).toBe('All good');
    });

    it('a window that failed closes itself and the notice says why', async () => {
      appRendered(true);
      const { ErrorBoundary } = await import('../../src/views/ui/ErrorBoundary.tsx');
      const onClose = vi.fn();
      const props: Omit<ComponentProps<typeof ErrorBoundary>, 'children'> = { scope: 'window', onClose };
      view = await mount(createElement(ErrorBoundary, props as ComponentProps<typeof ErrorBoundary>, createElement(Broken)));
      expect(onClose).toHaveBeenCalled();
      expect(view.container.querySelector('[role="alert"]')).toBeNull();
      expect(store.getState().snack?.message).toBe(i18n.t().crash.snack);
    });
  });
});
