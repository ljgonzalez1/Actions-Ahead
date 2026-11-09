import { useMemo } from 'react';
import { markdownHtml } from '../../lib/markdown.ts';

/** A description written in Markdown, cleaned (see lib/markdown.ts) */
export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const html = useMemo(() => markdownHtml(text), [text]);
  return <div className={`markdown ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}
