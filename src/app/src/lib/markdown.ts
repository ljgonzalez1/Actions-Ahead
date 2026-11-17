import DOMPurify from 'dompurify';
import { marked } from 'marked';

/**
 * Markdown of descriptions and documents (REQ_MARKDOWN), always cleaned before it is shown: no
 * scripts, styles, forms, frames, images or anything remote; links only to http(s), mail and
 * telephone, opened outside the app without the referrer. Descriptions keep their line breaks
 * («breaks»); lists, emphasis, links and code work as in GitHub (GFM).
 */

let hooked = false;
function hook(): void {
  if (hooked) return;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? '';
      if (!/^(https?:|mailto:|tel:|#)/i.test(href)) node.removeAttribute('href');
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer nofollow');
    }
  });
  hooked = true;
}

const FORBID_TAGS = ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'img', 'video', 'audio', 'source', 'svg', 'math', 'link', 'meta', 'base'];

/** Cleaned HTML from Markdown (or from HTML already converted) */
export function cleanHtml(html: string): string {
  hook();
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS, FORBID_ATTR: ['style', 'class', 'id'] });
}

const CACHE_MAX = 400;
const cache = new Map<string, string>();

/** The HTML of a description (cached: the same texts are drawn often) */
export function markdownHtml(text: string, opts: { breaks?: boolean } = {}): string {
  const breaks = opts.breaks ?? true;
  const key = `${breaks ? 1 : 0}${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const html = cleanHtml(marked.parse(text, { async: false, gfm: true, breaks }));
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, html);
  return html;
}

/** The text of a description without its marks (tooltips, cards, search) */
export function markdownPlain(text: string): string {
  if (typeof document === 'undefined') return text;
  const div = document.createElement('div');
  div.innerHTML = markdownHtml(text);
  // Items and paragraphs keep a separation
  for (const el of div.querySelectorAll('li, p, br, h1, h2, h3, h4, h5, h6')) el.append(' ');
  return (div.textContent ?? '').replace(/\s+/g, ' ').trim();
}
