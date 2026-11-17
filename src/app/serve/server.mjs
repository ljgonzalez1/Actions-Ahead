// Site server (the «web» image, several instances behind the gateway): the built files
// (precompressed), the page metadata in the visitor's language, a manifest whose icons and
// colours follow the device (light or dark), and the files for search engines and AI assistants
// (robots.txt, sitemap.xml, ai.txt, llms.txt, llms-full.txt) built with the domain from .env.
// The API is not served here: the gateway sends /api/ to the API instances. Only the hosts of
// ALLOWED_HOSTS are answered. No dependencies: Node modules only.
//
//  · REQ_URL_SERVICES, REQ_API_CHAIN, REQ_API_PATH: PUBLIC_APP_URL is the public address of the
//    site; PUBLIC_API_URL lists the addresses of the API in the order the app tries them («self»:
//    the address the page is opened on) and API_BASE_PATH its path. They are written into the page
//    (<meta name="ap-api-addresses">, «ap-api-path») with the identity of the API («ap-api-instance»,
//    so the app can tell this API from another one) and allowed by the Content-Security-Policy
//    (connect-src, img-src). With API_INTERNAL_URL (compose: the gateway) the server asks the API for
//    its identity and the addresses in force (the administration may change them, REQ_NETWORK_PANEL) and
//    whether a host it does not know is allowed now; without it, .env decides. Everything is read at
//    run time, so the same image serves any topology.
//  · REQ_SHARE_PATH: /shr/{token} is the read-only view of a shared link: the page is served
//    for it (opened directly or reloaded), never indexed, and the token never leaves in a Referer.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';
import { extname, join, normalize, resolve, sep } from 'node:path';

/* ───────────── Settings (.env) ───────────── */

const ROOT = resolve(process.argv[2] ?? new URL('../dist', import.meta.url).pathname);
const DEFAULT_PORT = 3000;
const PORT = Number.parseInt(process.env.PORT ?? String(DEFAULT_PORT), 10) || DEFAULT_PORT;
const PUBLIC_URL = (process.env.PUBLIC_APP_URL ?? '').trim().replace(/\/+$/, '');
/** An address of the API: «self» or a plain http(s) origin (scheme://host[:port]); anything else is left out */
const API_ADDRESS = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$|^https?:\/\/\[[0-9A-Fa-f:.]+\](?::\d{1,5})?$/;
const API_ADDRESSES_MAX = 16;
function apiAddressesOf(raw) {
  const out = [];
  for (const part of (Array.isArray(raw) ? raw : String(raw ?? '').split(/[\s,]+/))) {
    const v = String(part ?? '').trim().replace(/\/+$/, '').toLowerCase();
    if (!v || out.includes(v)) continue;
    if (v === 'self' || (v.length <= 300 && API_ADDRESS.test(v))) out.push(v);
  }
  return out.slice(0, API_ADDRESSES_MAX);
}
const ENV_API_ADDRESSES = apiAddressesOf(process.env.PUBLIC_API_URL);
/** API_BASE_PATH (only in .env): «/api/» or a path below it; anything else is «/api/» (the gateway refuses to start with it) */
function apiPathOf(raw) {
  const v = String(raw ?? '').trim();
  const p = v === '' ? '/api/' : v.endsWith('/') ? v : `${v}/`;
  return p.length <= 120 && /^\/api\/(?:[A-Za-z0-9._~-]+\/)*$/.test(p) && !/\/\.{1,2}\//.test(p) ? p : '/api/';
}
const API_PATH = apiPathOf(process.env.API_BASE_PATH);
/** Where this server reaches the API (compose: the gateway, http://gateway:8080); empty: never asked */
const API_INTERNAL = (() => {
  const v = String(process.env.API_INTERNAL_URL ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\/[A-Za-z0-9.:[\]-]+$/.test(v) ? v : '';
})();
const API_REFRESH_MS = 60_000;
const API_ASK_TIMEOUT_MS = 2_000;
const HOST_CHECK_MS = 60_000;
const HOST_CHECK_MAX = 512;
/** Shared views (REQ_SHARE_PATH): the path is reserved for them */
const SHARE_PREFIX = '/shr/';
const TEXT_MAX = { name: 80, description: 300, host: 200, header: 300 };
const SITE_NAME = clean(process.env.SITE_NAME, TEXT_MAX.name);
const SITE_DESCRIPTION = clean(process.env.SITE_DESCRIPTION, TEXT_MAX.description);
/**
 * REQ_LANDING_LANGUAGE: the name and the description of the site follow the visitor's language. Each
 * language may have its own (SITE_NAME_ES, SITE_NAME_EN, SITE_NAME_PT, SITE_NAME_FR and the same for
 * SITE_DESCRIPTION_…); otherwise SITE_NAME / SITE_DESCRIPTION; otherwise the texts of the app in that
 * language.
 */
// Read by name, one per language (example.env documents each of them)
const SITE_NAMES = {
  ES: clean(process.env.SITE_NAME_ES, TEXT_MAX.name),
  EN: clean(process.env.SITE_NAME_EN, TEXT_MAX.name),
  PT: clean(process.env.SITE_NAME_PT, TEXT_MAX.name),
  FR: clean(process.env.SITE_NAME_FR, TEXT_MAX.name),
};
const SITE_DESCRIPTIONS = {
  ES: clean(process.env.SITE_DESCRIPTION_ES, TEXT_MAX.description),
  EN: clean(process.env.SITE_DESCRIPTION_EN, TEXT_MAX.description),
  PT: clean(process.env.SITE_DESCRIPTION_PT, TEXT_MAX.description),
  FR: clean(process.env.SITE_DESCRIPTION_FR, TEXT_MAX.description),
};
const languageOf = (code) => String(seo().locales[code]?.language ?? String(code).split('_')[0]).toUpperCase();
/** The name of the site in a language (the app's own name when .env has none) */
const siteName = (code, t) => SITE_NAMES[languageOf(code)] || SITE_NAME || t.name;
const siteDescription = (code, t) => SITE_DESCRIPTIONS[languageOf(code)] || SITE_DESCRIPTION || t.description;
/** Whether .env names the site in that language (the title then reads «name — tagline») */
const namedIn = (code) => !!(SITE_NAMES[languageOf(code)] || SITE_NAME);
const ALLOW_AI = !/^(0|false|no|off)$/i.test(process.env.ALLOW_AI_CRAWLERS ?? 'true');
const ALLOW_INDEX = !/^(0|false|no|off)$/i.test(process.env.ALLOW_INDEXING ?? 'true');
const YEAR_S = 31_536_000;
const SEO_IMAGE = { path: '/og-image.jpg', type: 'image/jpeg', width: 1200, height: 630 };
const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'anthropic-ai', 'PerplexityBot', 'Perplexity-User', 'Google-Extended', 'Applebot-Extended', 'CCBot', 'Bytespider', 'Meta-ExternalAgent', 'Amazonbot', 'cohere-ai', 'MistralAI-User', 'DuckAssistBot'];

function clean(v, max) {
  return String(v ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>"]/g, '')
    .trim()
    .slice(0, max);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/* ───────────── Allowed hosts (same rules as the API) ───────────── */

function cleanHost(raw) {
  let v = String(raw ?? '').trim().toLowerCase();
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  v = v.split('/')[0] ?? '';
  if (v.startsWith('[')) v = v.slice(1, v.indexOf(']') > 0 ? v.indexOf(']') : undefined);
  else if ((v.match(/:/g) ?? []).length === 1) v = v.split(':')[0] ?? '';
  return v.replace(/\.$/, '');
}

const HOSTS = (() => {
  const list = (process.env.ALLOWED_HOSTS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!list.length || list.some((x) => x === '0.0.0.0' || x === '*')) return { any: true, exact: new Set(), suffixes: [] };
  const exact = new Set();
  const suffixes = [];
  for (const item of list) {
    if (item.startsWith('*.')) suffixes.push(`.${cleanHost(item.slice(2))}`);
    else exact.add(cleanHost(item));
  }
  return { any: false, exact, suffixes };
})();

function hostAllowed(header) {
  if (HOSTS.any) return true;
  const host = cleanHost(header);
  return !!host && (HOSTS.exact.has(host) || HOSTS.suffixes.some((s) => host.endsWith(s)));
}

/* ───────────── The API, asked through the gateway (REQ_API_CHAIN, REQ_NETWORK_PANEL) ───────────── */

/** A GET of the API with the given Host (the API answers only allowed hosts): { status, body } or null */
function askApi(path, host) {
  if (!API_INTERNAL) return Promise.resolve(null);
  return new Promise((done) => {
    let url;
    try {
      url = new URL(`${API_INTERNAL}${API_PATH}${path}`);
    } catch {
      return done(null);
    }
    const get = url.protocol === 'https:' ? httpsGet : httpGet;
    const req = get(url, { headers: { host, accept: 'application/json' }, timeout: API_ASK_TIMEOUT_MS }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => {
        if (data.length < 65_536) data += c;
      });
      res.on('end', () => {
        let body = null;
        try {
          body = data ? JSON.parse(data) : null;
        } catch {
          body = null;
        }
        done({ status: res.statusCode ?? 0, body });
      });
      res.on('error', () => done(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => done(null));
  });
}

/** The identity of the API and its addresses in force (refreshed every minute, in the background) */
const apiInfo = { instance: '', addresses: null, at: 0, tried: 0, asking: false };
const INSTANCE = /^[A-Za-z0-9_-]{8,64}$/;
const API_RETRY_MS = 10_000;
function refreshApiInfo(host) {
  const now = Date.now();
  if (!API_INTERNAL || apiInfo.asking || now - apiInfo.at < API_REFRESH_MS || now - apiInfo.tried < API_RETRY_MS) return;
  apiInfo.asking = true;
  apiInfo.tried = now;
  void askApi('instance', host)
    .then((r) => {
      if (r?.status !== 200 || !r.body || !INSTANCE.test(String(r.body.instance ?? ''))) return;
      apiInfo.instance = String(r.body.instance);
      const list = apiAddressesOf(Array.isArray(r.body.addresses) ? r.body.addresses : []);
      apiInfo.addresses = list.length ? list : null;
      apiInfo.at = Date.now();
    })
    .finally(() => {
      apiInfo.asking = false;
    });
}
const apiAddresses = () => apiInfo.addresses ?? (ENV_API_ADDRESSES.length ? ENV_API_ADDRESSES : ['self']);
/** The origins of the API other than the page's own (for the Content-Security-Policy) */
const apiOrigins = () => apiAddresses().filter((a) => a !== 'self');
/** A host to ask with before any request came (the site's own address, or the first allowed one) */
const defaultHost = () => (PUBLIC_URL ? cleanHost(PUBLIC_URL) : '') || [...HOSTS.exact][0] || 'localhost';

/**
 * Whether a host is allowed: the API decides (ALLOWED_HOSTS or the list of the administration,
 * REQ_NETWORK_PANEL), remembered for a minute; .env decides when the API cannot be asked.
 */
const hostVerdicts = new Map();
async function hostAllowedNow(header) {
  const host = cleanHost(header);
  if (!host) return false;
  if (!API_INTERNAL) return hostAllowed(header);
  const hit = hostVerdicts.get(host);
  if (hit && Date.now() - hit.at < HOST_CHECK_MS) return hit.ok;
  const r = await askApi('ping', String(header).slice(0, TEXT_MAX.host));
  const ok = r?.status === 204 ? true : r?.status === 421 ? false : null;
  if (ok === null) return hostAllowed(header);
  if (hostVerdicts.size >= HOST_CHECK_MAX) hostVerdicts.delete(hostVerdicts.keys().next().value);
  hostVerdicts.set(host, { ok, at: Date.now() });
  return ok;
}

/* ───────────── Build files ───────────── */

/** The build files are read again when they change (a new build replaces them in place) */
function cached(file, parse, fallback) {
  let mtime = -1;
  let value = fallback;
  return () => {
    try {
      const m = statSync(join(ROOT, file)).mtimeMs;
      if (m !== mtime) {
        value = parse(readFileSync(join(ROOT, file), 'utf8'));
        mtime = m;
      }
    } catch {
      /* missing: the last good value (or the fallback) stays */
    }
    return value;
  };
}

const NOT_BUILT = '<!doctype html><title>Action Plan</title><p>The site is not built.</p>';
const buildInfo = cached('version.json', JSON.parse, {});
/** The version of the plan format: the version of the application, written by the build into version.json */
const formatVersion = () => String(buildInfo().version ?? '');
const seoInfo = cached('seo.json', JSON.parse, { fallback: 'en_US', locales: {} });
const indexHtml = cached('index.html', (t) => t, NOT_BUILT);
const manifestFile = cached('manifest.webmanifest', JSON.parse, {});
const builtAt = () => {
  try {
    return statSync(join(ROOT, 'index.html')).mtime.toISOString().slice(0, 10);
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
};

/** The Content-Security-Policy: the origins of the API are added to connect-src and img-src when they are not the site's */
function contentSecurityPolicy(origins = []) {
  const api = origins.length ? ` ${origins.join(' ')}` : '';
  return `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:${api}; media-src 'self' blob:${api}; font-src 'self'; connect-src 'self'${api}; worker-src 'self' blob:; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'`;
}

const SECURITY = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
};

/* ───────────── Language of the visitor (never in the address) ───────────── */

const SEO_DEFAULT = { fallback: 'en_US', locales: {} };
const seo = () => seoInfo() ?? SEO_DEFAULT;
const localeCodes = () => Object.keys(seo().locales);

function cookieLocale(req) {
  const m = /(?:^|;\s*)ap_locale=([A-Za-z_]{2,10})/.exec(req.headers.cookie ?? '');
  return m && localeCodes().includes(m[1]) ? m[1] : null;
}

function acceptLocale(req) {
  const header = String(req.headers['accept-language'] ?? '').slice(0, TEXT_MAX.header);
  const wanted = header
    .split(',')
    .map((part) => {
      const [tag, q] = part.trim().split(';q=');
      return { tag: (tag ?? '').toLowerCase(), q: q === undefined ? 1 : Number(q) || 0 };
    })
    .filter((x) => x.tag && x.tag !== '*')
    .sort((a, b) => b.q - a.q);
  for (const { tag } of wanted) {
    const exact = localeCodes().find((c) => seo().locales[c].bcp47.toLowerCase() === tag);
    if (exact) return exact;
    const lang = tag.split('-')[0];
    const same = localeCodes().find((c) => seo().locales[c].language === lang);
    if (same) return same;
  }
  return null;
}

const localeOf = (req) => cookieLocale(req) ?? acceptLocale(req) ?? seo().fallback;
const textsOf = (code) => seo().locales[code] ?? seo().locales[seo().fallback] ?? { bcp47: 'en', name: 'Action Plan', title: 'Action Plan', description: '', keywords: '', tagline: '', hostTitle: 'Address not allowed', hostBody: 'This site is not available at {host}.', calendar: 'Calendar', noscript: 'This application needs JavaScript.' };

const base = (req) => PUBLIC_URL || `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${clean(req.headers['x-forwarded-host'] ?? req.headers.host, TEXT_MAX.host) || 'localhost'}`;

/* ───────────── Page metadata (SEO) ───────────── */

function page(req) {
  const code = localeOf(req);
  const t = textsOf(code);
  const name = siteName(code, t);
  const title = namedIn(code) ? `${name} — ${t.tagline}` : t.title;
  const description = siteDescription(code, t);
  const url = `${base(req)}/`;
  const ogLocale = t.bcp47.replace('-', '_');
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name,
    description,
    url,
    applicationCategory: 'ProductivityApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript',
    inLanguage: localeCodes().map((c) => seo().locales[c].bcp47),
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    ...(buildInfo().build ? { softwareVersion: buildInfo().build } : {}),
  };
  const meta = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}" />`,
    `<meta name="keywords" content="${esc(t.keywords)}" />`,
    `<meta name="robots" content="${ALLOW_INDEX ? 'index, follow' : 'noindex, nofollow'}" />`,
    `<link rel="canonical" href="${esc(url)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${esc(name)}" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:locale" content="${esc(ogLocale)}" />`,
    ...localeCodes().filter((c) => c !== code).map((c) => `<meta property="og:locale:alternate" content="${esc(seo().locales[c].bcp47.replace('-', '_'))}" />`),
    `<meta property="og:image" content="${esc(base(req) + SEO_IMAGE.path)}" />`,
    `<meta property="og:image:type" content="${SEO_IMAGE.type}" />`,
    `<meta property="og:image:width" content="${SEO_IMAGE.width}" />`,
    `<meta property="og:image:height" content="${SEO_IMAGE.height}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(title)}" />`,
    `<meta name="twitter:description" content="${esc(description)}" />`,
    `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`,
  ].join('\n    ');
  // REQ_API_CHAIN: the addresses of the API in order, its path and its identity (the app checks every address with it)
  const apiMeta = [
    `<meta name="ap-api-addresses" content="${esc(apiAddresses().join(' '))}" />`,
    `<meta name="ap-api-path" content="${esc(API_PATH)}" />`,
    `<meta name="ap-api-instance" content="${esc(apiInfo.instance)}" />`,
  ].join('\n    ');
  return indexHtml().replace(/<html lang="[^"]*"/, `<html lang="${esc(t.bcp47)}"`)
    .replace(/<!--seo-->[\s\S]*?<!--\/seo-->/, `${meta}\n    ${apiMeta}`)
    .replace(/content="Action Plan"/g, `content="${esc(name)}"`)
    .replace(/<noscript>[\s\S]*?<\/noscript>/, `<noscript>${esc(t.noscript)}</noscript>`);
}

/** Colours of the two themes (the same as the app) */
const THEME = { light: '#f3f1ec', dark: '#1d1e22' };
/** The browser tells the colour scheme of the device when asked for it (client hint) */
const COLOR_HINT = 'Sec-CH-Prefers-Color-Scheme';
const isDark = (req) => String(req.headers['sec-ch-prefers-color-scheme'] ?? '').toLowerCase() === 'dark';

/** The manifest in the visitor's language, with the icons and colours of the device's theme */
function manifest(req) {
  const t = textsOf(localeOf(req));
  const file = manifestFile();
  const code = localeOf(req);
  const name = siteName(code, t);
  const theme = isDark(req) ? 'dark' : 'light';
  return JSON.stringify({
    ...file,
    name,
    short_name: name.length > 12 ? name.split(' ')[0] : name,
    description: siteDescription(code, t),
    lang: t.bcp47,
    background_color: THEME[theme],
    theme_color: THEME[theme],
    icons: (file.icons ?? []).map((i) => ({ ...i, src: String(i.src).replace('/icons/light/', `/icons/${theme}/`) })),
    shortcuts: (file.shortcuts ?? []).map((s) => ({ ...s, name: t.calendar, short_name: t.calendar, icons: (s.icons ?? []).map((i) => ({ ...i, src: String(i.src).replace('/icons/light/', `/icons/${theme}/`) })) })),
  });
}

function hostPage(req) {
  const t = textsOf(localeOf(req));
  const host = esc(clean(req.headers.host, TEXT_MAX.host));
  return `<!doctype html><html lang="${esc(t.bcp47)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(t.hostTitle)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;background:#f3f1ec;color:#1c1b19}@media(prefers-color-scheme:dark){body{background:#1d1e22;color:#ecebe7}}main{max-width:32rem;padding:2rem;text-align:center}h1{font-size:1.5rem;margin:0 0 .75rem}p{line-height:1.5;opacity:.85}</style></head>
<body><main><h1>${esc(t.hostTitle)}</h1><p>${esc(t.hostBody).replace('{host}', `<strong>${host}</strong>`)}</p></main></body></html>`;
}

/* ───────────── Files for search engines and AI assistants (English) ───────────── */

function robots(req) {
  const lines = [`# ${SITE_NAME || 'Action Plan'}`, 'User-agent: *', ALLOW_INDEX ? 'Allow: /' : 'Disallow: /', 'Allow: /llms.txt', 'Allow: /llms-full.txt', 'Allow: /ai.txt', 'Disallow: /api/', `Disallow: ${SHARE_PREFIX}`, ''];
  lines.push('# AI assistants and search engines (see /ai.txt)');
  for (const bot of AI_BOTS) lines.push(`User-agent: ${bot}`, ALLOW_AI ? 'Allow: /' : 'Disallow: /', 'Disallow: /api/', `Disallow: ${SHARE_PREFIX}`, '');
  lines.push(`Sitemap: ${base(req)}/sitemap.xml`, '');
  return lines.join('\n');
}

function sitemap(req) {
  const urls = ['/', '/llms.txt', '/llms-full.txt'];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${esc(base(req) + u)}</loc><lastmod>${builtAt()}</lastmod><changefreq>${u === '/' ? 'weekly' : 'monthly'}</changefreq></url>`)
    .join('\n')}\n</urlset>\n`;
}

function aiTxt(req) {
  return [
    `# ai.txt — permissions for artificial intelligence systems · ${SITE_NAME || 'Action Plan'}`,
    `# More information for language models: ${base(req)}/llms.txt`,
    'User-Agent: *',
    ALLOW_AI ? 'Allow: /' : 'Disallow: /',
    'Allow: /llms.txt',
    'Allow: /llms-full.txt',
    'Disallow: /api/',
    `Disallow: ${SHARE_PREFIX}`,
    '',
    '# The content of every plan is private (it requires signing in) and is not available for training or crawling.',
    '',
  ].join('\n');
}

function llms(req) {
  const b = base(req);
  const t = textsOf(seo().fallback);
  const name = siteName(seo().fallback, t);
  return `# ${name}

> ${siteDescription(seo().fallback, t)}

${name} is an installable web application (PWA) that shows an action plan as a diagram, like a metro map: every line is an area or macro task with its own colour, goal and priority, lines are grouped in tabs by topic, and every step (task, wait, decision, milestone, document, uncertainty) is connected to the steps it depends on. Each user has their own plan, edited on the site (diagram or board) or uploaded as a YAML file (tasks.yaml); progress is saved in a database and synchronized between the user's devices. The interface is available in Spanish, English (United States and United Kingdom), French (Canada) and Portuguese (Brazil).

## Documentation

- [Extended description](${b}/llms-full.txt): features, the tasks.yaml format, identifiers, and how to ask an assistant to create or change a plan.

## Notes

- The content of every plan is private: it requires signing in. The API (/api/) is not public.
- To create or change a plan with an AI assistant, the app builds a Word document in the user's language (Settings → Plan → Assistant prompts).
`;
}

function llmsFull(req) {
  const FORMAT = formatVersion() || 'see /version.json';
  const b = base(req);
  const t = textsOf(seo().fallback);
  const name = siteName(seo().fallback, t);
  return `# ${name} — extended description

> ${siteDescription(seo().fallback, t)}

Site: ${b}
Version: ${formatVersion() || 'unknown'} (build ${buildInfo().build || 'unknown'})

## What it does

- Diagram of the plan: coloured columns (lines) with steps connected by tracks that never overlap; START at the top, the goal of every line at its end. A board view shows the same plan as columns of cards.
- Tabs group lines by topic (a line can be in several tabs; the main tab shows them all). Dependencies between tabs are marked and jump to the other tab.
- Priorities per line: high, normal, secondary or optional.
- Every user has their own plan. The administrator (defined in the server settings) manages accounts: requests from the registration form, approval, freezing, deletion, an activity log, a table of IP addresses and database trimming. It has no plan.
- Editing on the site: a wizard to add lines and steps; connections (requirements, decisions with options, suggested order, shared lines); dates (fixed, relative to other steps, soft and hard deadlines, waits, expected answers); files (photos, PDF, Markdown, text) with thumbnails and viewers. The server checks every change and must confirm it in time, or nothing is saved: circular dependencies and contradictory dates are rejected with the exact reason; deadlines that may be missed are accepted with a warning.
- Upload and download of a YAML file (the whole plan, or only some lines): the file is cleaned, checked strictly (English keys) and summarized before it is applied; the previous plan is kept as a backup.
- Countdowns (days, hours and minutes) to the start and the end of every step; when 48 hours pass after the date of a step without checking it, it fails together with what depends on it, and checking it later reopens the line after a confirmation.
- Collapse, archive, cancel and delete lines; after completing a line the app offers to archive it.
- Calendar: month, week and list on large screens; a week strip with a list on phones.
- Push notifications before every important date; several devices of the same user stay in sync.
- Works offline (installable PWA); light and dark themes that follow the device.

## The tasks.yaml file (format ${FORMAT}, English keys)

\`\`\`yaml
format: ${FORMAT}
plan:
  title: "Moving house"
  start: 2027-03-01
tabs:
  - { id: HOME, name: "Home", icon: house }
lines:
  - id: FLAT
    name: "Find a flat"
    goal: FLAT_SIGNED
    priority: high
    tabs: [HOME]
    steps:
      - { id: FLAT_SEARCH, title: "Search listings", state: pending }
      - { id: FLAT_VISIT, title: "Visit flats", requires: FLAT_SEARCH, state: pending }
      - { id: FLAT_SIGNED, type: milestone, title: "Lease signed", requires: FLAT_VISIT, deadline: 2027-04-15 }
\`\`\`

- Steps: id (UPPER_CASE key with the prefix of its line), title, type (task, wait, decision, milestone, document, uncertainty, note, junction), requires (expression: «A and (B or C="Yes")»), dates (date, not_before, due, deadline, auto_complete, expected, duration, validity), state (done, pending, or the choice of a decision), options (decisions), repeat, restarts, links, contacts, address, tags.
- Lines: id (2 to 6 uppercase letters or digits), name, goal (a step of the line), priority, tabs, steps; archived and cancelled are kept.
- Identifiers: the app keeps a uid of 64 characters [A-Za-z0-9] for every plan, tab, line and step. Keep existing uids when editing a file; new elements may omit them.
- Keys and fixed values are always English; texts may be in any language.

## Privacy

Plans, progress and files are private to each account. Nothing is shared with third parties.
`;
}

/* ───────────── Static files ───────────── */

const HASHED = /\/assets\/.+-[A-Za-z0-9_-]{8,}\.(js|css|woff2|wasm|svg|png|webp|mjs)$/;

function serveFile(req, res, file, rel) {
  const ext = extname(file).toLowerCase();
  const type = TYPES[ext] ?? 'application/octet-stream';
  const headers = { 'Content-Type': type, Vary: 'Accept-Encoding' };
  if (HASHED.test(rel)) headers['Cache-Control'] = `public, max-age=${YEAR_S}, immutable`;
  else if (rel === '/sw.js' || rel === '/version.json') headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
  else headers['Cache-Control'] = 'public, max-age=0, must-revalidate';
  const accept = String(req.headers['accept-encoding'] ?? '');
  let path = file;
  if (/\bbr\b/.test(accept) && existsSync(`${file}.br`)) {
    path = `${file}.br`;
    headers['Content-Encoding'] = 'br';
  } else if (/\bgzip\b/.test(accept) && existsSync(`${file}.gz`)) {
    path = `${file}.gz`;
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = String(statSync(path).size);
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  createReadStream(path).pipe(res);
}

function send(req, res, status, type, body, extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-cache', ...extra });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/* ───────────── Server ───────────── */

const server = createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
  res.setHeader('Content-Security-Policy', contentSecurityPolicy(apiOrigins()));
  if (req.headers['x-forwarded-proto'] === 'https') res.setHeader('Strict-Transport-Security', `max-age=${YEAR_S}; includeSubDomains`);
  let path;
  try {
    path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  } catch {
    return send(req, res, 400, 'text/plain; charset=utf-8', 'Bad request');
  }
  if (path === '/healthz') return send(req, res, 200, 'text/plain; charset=utf-8', 'ok');
  if (!(await hostAllowedNow(req.headers.host))) return send(req, res, 421, 'text/html; charset=utf-8', hostPage(req), { Vary: 'Accept-Language, Cookie' });
  refreshApiInfo(String(req.headers.host).slice(0, TEXT_MAX.host));
  // The API lives behind the gateway, never here
  if (path.startsWith('/api/')) return send(req, res, 404, 'application/json; charset=utf-8', JSON.stringify({ error: { code: 'not-found', message: 'Not found' } }));
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, 'text/plain; charset=utf-8', 'Method not allowed', { Allow: 'GET, HEAD' });

  switch (path) {
    case '/robots.txt':
      return send(req, res, 200, 'text/plain; charset=utf-8', robots(req));
    case '/sitemap.xml':
      return send(req, res, 200, 'application/xml; charset=utf-8', sitemap(req));
    case '/ai.txt':
      return send(req, res, 200, 'text/plain; charset=utf-8', aiTxt(req));
    case '/llms.txt':
      return send(req, res, 200, 'text/plain; charset=utf-8', llms(req));
    case '/llms-full.txt':
      return send(req, res, 200, 'text/plain; charset=utf-8', llmsFull(req));
    case '/manifest.webmanifest':
      return send(req, res, 200, 'application/manifest+json; charset=utf-8', manifest(req), { Vary: `Accept-Language, Cookie, ${COLOR_HINT}` });
    case '/':
    case '/index.html':
      return send(req, res, 200, 'text/html; charset=utf-8', page(req), { Vary: 'Accept-Language, Cookie', 'Cache-Control': 'no-cache', 'Accept-CH': COLOR_HINT });
    default:
      break;
  }
  const file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT + sep)) return send(req, res, 403, 'text/plain; charset=utf-8', 'Forbidden');
  if (existsSync(file) && statSync(file).isFile() && !file.endsWith('.br') && !file.endsWith('.gz')) return serveFile(req, res, file, path);
  // A shared view (REQ_SHARE_PATH): the page, opened directly or reloaded; never indexed, and the
  // token in the address never travels in a Referer. The view itself asks /api/share/{token}.
  if (path === SHARE_PREFIX.slice(0, -1) || path.startsWith(SHARE_PREFIX)) {
    return send(req, res, 200, 'text/html; charset=utf-8', page(req), { Vary: 'Accept-Language, Cookie', 'Cache-Control': 'no-cache', 'Accept-CH': COLOR_HINT, 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' });
  }
  // Addresses of the app (no extension): the page; anything else does not exist
  if (!extname(path)) return send(req, res, 200, 'text/html; charset=utf-8', page(req), { Vary: 'Accept-Language, Cookie', 'Cache-Control': 'no-cache', 'Accept-CH': COLOR_HINT });
  return send(req, res, 404, 'text/plain; charset=utf-8', 'Not found');
});

server.keepAliveTimeout = 65_000;
server.listen(PORT, () => {
  console.log(`Site on :${PORT} · hosts: ${HOSTS.any ? 'any' : [...HOSTS.exact, ...HOSTS.suffixes.map((s) => `*${s}`)].join(', ')} · API: ${apiAddresses().join(' ')} ${API_PATH}${API_INTERNAL ? ` (asked at ${API_INTERNAL})` : ''}`);
  // The identity of the API before the first visitor (the gateway may still be starting: asked again later)
  refreshApiInfo(defaultHost());
});
