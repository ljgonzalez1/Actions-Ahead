/**
 * Search engines, social previews and assistants (the localized texts are in the messages files).
 */

export const SEO = {
  /** Default name when SITE_NAME is not set in .env */
  siteName: 'Action Plan',
  /** Social preview image (served from the site root) */
  ogImage: '/og-image.png',
  ogImageWidth: 1200,
  ogImageHeight: 630,
  twitterCard: 'summary_large_image',
  /** schema.org type of the application (JSON-LD) */
  schemaCategory: 'ProductivityApplication',
  /** Public pages listed in the sitemap (the app itself requires a session) */
  publicPaths: ['/'],
  sitemapChangeFreq: 'monthly',
} as const;

/** Crawlers of AI assistants (ALLOW_AI_CRAWLERS in .env) */
export const AI_CRAWLERS = [
  'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'anthropic-ai', 'PerplexityBot', 'Perplexity-User',
  'Google-Extended', 'Applebot-Extended', 'CCBot', 'Bytespider', 'Meta-ExternalAgent', 'Amazonbot', 'cohere-ai', 'MistralAI-User', 'DuckAssistBot',
] as const;
