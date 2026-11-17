// @vitest-environment jsdom
import { createElement } from 'react';
import { act } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buttonByText, click, flush, installMatchMedia, loadLanguage, mount, type Mounted } from './dom.ts';

/**
 * REQ_LANDING: the sign-in is the first screen of a longer page that explains the app in plain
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

describe('REQ_LANDING · the landing page', () => {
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

describe('the landing page goes on below the sign-in', () => {
  it('says plainly that the page continues, and what is below (on every screen size)', async () => {
    await render(true);
    const l = i18n.t().areas.flows.landing;
    const cue = document.querySelector('a.landing-more-cue') as HTMLAnchorElement;
    expect(cue.getAttribute('href')).toBe('#landing-more');
    expect(cue.textContent).toContain(l.more);
    expect(cue.textContent).toContain(l.moreHint);
    expect(document.getElementById('landing-more')).not.toBeNull();
  });

  it('shows screenshots of every view, for the theme in force and the size of the screen', async () => {
    await render(true);
    const { SCREEN_VIEWS, SCREENS_PHONE_MAX_PX, screenFile } = await import('../../src/views/auth/Landing.tsx');
    const s = i18n.t().areas.flows.landing.screens;
    const section = document.getElementById('landing-screens') as HTMLElement;
    // It is the first section under the sign-in
    expect(document.getElementById('landing-more')?.firstElementChild).toBe(section);
    expect(section.querySelector('h2')?.textContent).toBe(s.title);
    const tabs = [...section.querySelectorAll('[role="tab"]')] as HTMLButtonElement[];
    expect(tabs.map((t) => t.textContent)).toEqual(SCREEN_VIEWS.map((v) => s.tabs[v]));
    for (const [i, view] of SCREEN_VIEWS.entries()) {
      await click(tabs[i]);
      expect(tabs[i]?.getAttribute('aria-selected')).toBe('true');
      const pictures = [...section.querySelectorAll('picture')];
      expect(pictures.map((p) => p.className)).toEqual(['landing-shot-light', 'landing-shot-dark']);
      for (const [k, theme] of (['light', 'dark'] as const).entries()) {
        const p = pictures[k] as HTMLPictureElement;
        expect(p.querySelector('img')?.getAttribute('src')).toBe(screenFile(view, 'desktop', theme));
        expect(p.querySelector('img')?.getAttribute('alt')).toBe(s.alt[view]);
        expect(p.querySelector('img')?.getAttribute('loading')).toBe('lazy');
        const source = p.querySelector('source') as HTMLSourceElement;
        expect(source.getAttribute('media')).toBe(`(max-width: ${SCREENS_PHONE_MAX_PX}px)`);
        expect(source.getAttribute('srcset')).toBe(screenFile(view, 'mobile', theme));
      }
      expect(section.querySelector('figcaption')?.textContent).toBe(s.captions[view]);
    }
  });

  it('offers the account as free in every language', async () => {
    for (const code of ['en_US', 'es_CL'] as const) {
      await i18n.setLocale(code);
      const m = i18n.t();
      expect(m.areas.flows.landing.register.toLowerCase()).toMatch(/free|gratis/);
      expect(m.register.button.toLowerCase()).toMatch(/free|gratis/);
    }
    await i18n.setLocale('es_CL');
  });
});
