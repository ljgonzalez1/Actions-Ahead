// @vitest-environment jsdom
import { createElement } from 'react';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buttonByText, click, flush, installMatchMedia, loadLanguage, mount, type Mounted } from './dom.ts';

/**
 * AP2_PORTADA: the sign-in is the first screen of a longer page that explains the app in plain
 * language; «Sign in» and «Request an account» stay reachable from the bar on top while scrolling
 * and open the card's forms; every illustration has its description.
 */

let i18n: Awaited<ReturnType<typeof loadLanguage>>;
let store: typeof import('../../src/app/store.ts');
let view: Mounted | null = null;

beforeAll(async () => {
  installMatchMedia();
  i18n = await loadLanguage('es_CL');
  store = await import('../../src/app/store.ts');
  Element.prototype.scrollIntoView = function scrollIntoView() {
    /* jsdom has no layout */
  };
});

afterEach(async () => {
  await view?.unmount();
  view = null;
});

async function render(registration: boolean) {
  await act(async () => store.update({ config: { ...(store.getState().config ?? ({} as never)), registration, passwordReset: false } as never }));
  const { LoginScreen } = await import('../../src/views/auth/LoginScreen.tsx');
  view = await mount(createElement(LoginScreen));
}

describe('AP2_PORTADA · the landing page', () => {
  it('explains the map, the steps, the views, the assistant, the devices and privacy, each with a described illustration', async () => {
    await render(true);
    const l = i18n.t().areas.flows.landing;
    const titles = [...document.querySelectorAll('.landing-section h2')].map((h) => h.textContent);
    expect(titles).toEqual([l.map.title, l.steps.title, l.views.title, l.ai.title, l.devices.title, l.privacy.title]);
    const figures = [...document.querySelectorAll('.landing-figure[role="img"]')];
    expect(figures).toHaveLength(6);
    for (const f of figures) expect(f.getAttribute('aria-label')?.length).toBeGreaterThan(20);
    // The pictures are decorative inside their described figure
    expect(document.querySelectorAll('.landing-figure svg:not([aria-hidden="true"])')).toHaveLength(0);
    expect(document.querySelector('.skip-link')?.getAttribute('href')).toBe('#login-card');
  });

  it('keeps «Sign in» and «Request an account» in the bar on top; each opens its form in the card', async () => {
    await render(true);
    const t = i18n.t();
    const bar = document.querySelector('.landing-bar') as HTMLElement;
    const signIn = buttonByText(t.login.signIn, bar);
    const request = buttonByText(t.areas.flows.landing.register, bar);
    expect(signIn).not.toBeNull();
    expect(request).not.toBeNull();
    await click(signIn);
    await flush();
    expect(document.querySelector('#login-card input[name="username"]')).not.toBeNull();
    await click(request);
    await flush();
    expect(document.querySelector('#login-card h1')?.textContent).toBe(t.register.title);
    // The end of the page offers the same two accesses
    const cta = document.querySelector('.landing-cta') as HTMLElement;
    await click(buttonByText(t.login.signIn, cta));
    await flush();
    expect(document.querySelector('#login-card input[name="username"]')).not.toBeNull();
  });

  it('without registration only «Sign in» is offered', async () => {
    await render(false);
    const bar = document.querySelector('.landing-bar') as HTMLElement;
    expect(buttonByText(i18n.t().areas.flows.landing.register, bar)).toBeNull();
    expect(buttonByText(i18n.t().login.signIn, bar)).not.toBeNull();
  });
});
