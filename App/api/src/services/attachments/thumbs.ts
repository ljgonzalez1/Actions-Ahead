import { PDF, THUMBNAIL } from '@plan/config';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { Log } from '../../bootstrap.ts';
import type { WorkerJob, WorkerReply } from './worker.ts';

/**
 * Client of the document worker thread: one worker per API instance, started on demand and
 * stopped after a while without work. A job that takes too long stops the worker (and is reported
 * as an invalid document); the next job starts a new one.
 */

const here = dirname(fileURLToPath(import.meta.url));
const bundled = !import.meta.url.endsWith('.ts');

/** Families drawn in text thumbnails (the same files the build copies to dist/fonts) */
export const THUMB_FONTS: ReadonlyArray<{ pkg: string; keep: RegExp }> = [
  { pkg: '@fontsource-variable/roboto-flex', keep: /^roboto-flex-(latin|latin-ext|greek|cyrillic|vietnamese)-full-normal\.woff2$/ },
  { pkg: '@fontsource/noto-sans-devanagari', keep: /^noto-sans-devanagari-devanagari-(400|700)-normal\.woff2$/ },
];

/** Font files for the worker: dist/fonts in the image, the font packages in development */
export function thumbFonts(dir?: string): string[] {
  const listed = (d: string, keep?: RegExp) =>
    existsSync(d)
      ? readdirSync(d)
          .filter((f) => /\.(woff2|ttf)$/.test(f) && (!keep || keep.test(f)))
          .map((f) => join(d, f))
      : [];
  if (dir) return listed(dir);
  const dist = listed(join(here, 'fonts'));
  if (dist.length) return dist;
  const req = createRequire(import.meta.url);
  return THUMB_FONTS.flatMap(({ pkg, keep }) => {
    try {
      return listed(join(dirname(req.resolve(`${pkg}/package.json`)), 'files'), keep);
    } catch {
      return [];
    }
  });
}

function standardFonts(): string | undefined {
  try {
    const req = createRequire(import.meta.url);
    const pkg = req.resolve('pdfjs-dist/package.json');
    return `${join(dirname(pkg), 'standard_fonts')}/`;
  } catch {
    return undefined;
  }
}

export interface DocResult {
  pages: number | null;
  thumb: Buffer | null;
  w: number;
  h: number;
}

export class DocumentRejected extends Error {
  constructor(readonly reason: 'encrypted' | 'invalid' | 'too-many-pages') {
    super(reason);
  }
}

export class ThumbWorker {
  private worker: Worker | null = null;
  private seq = 0;
  private waiting = new Map<number, { ok: (r: DocResult) => void; ko: (e: Error) => void; timer: NodeJS.Timeout }>();
  private idle: NodeJS.Timeout | null = null;

  constructor(
    private readonly log: Log,
    private readonly devFontDir?: string,
  ) {}

  private spawn(): Worker {
    if (this.worker) return this.worker;
    const url = bundled ? pathToFileURL(join(here, 'thumbs.worker.mjs')) : new URL('./worker.ts', import.meta.url);
    const w = new Worker(url, {
      workerData: { fonts: thumbFonts(this.devFontDir), standardFonts: standardFonts() },
      resourceLimits: { maxOldGenerationSizeMb: THUMBNAIL.workerHeapMb },
      execArgv: bundled ? [] : ['--import', 'tsx'],
    });
    w.on('message', (reply: WorkerReply) => {
      const job = this.waiting.get(reply.id);
      if (!job) return;
      clearTimeout(job.timer);
      this.waiting.delete(reply.id);
      if (reply.ok) job.ok({ pages: reply.pages, thumb: reply.thumb ? Buffer.from(reply.thumb) : null, w: reply.w, h: reply.h });
      else job.ko(new DocumentRejected(reply.reason));
      this.armIdle();
    });
    const fail = (err: unknown) => {
      for (const job of this.waiting.values()) {
        clearTimeout(job.timer);
        job.ko(new DocumentRejected('invalid'));
      }
      this.waiting.clear();
      if (this.worker === w) this.worker = null;
      if (err) this.log.warn(`Document worker stopped: ${err instanceof Error ? err.message : String(err)}`);
    };
    w.on('error', fail);
    w.on('exit', () => fail(null));
    w.unref();
    this.worker = w;
    return w;
  }

  private armIdle(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (!this.waiting.size) void this.stop();
    }, THUMBNAIL.workerIdleMs);
    this.idle.unref();
  }

  run(type: WorkerJob['type'], data: Uint8Array): Promise<DocResult> {
    const w = this.spawn();
    const id = ++this.seq;
    return new Promise((ok, ko) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        ko(new DocumentRejected('invalid'));
        void this.stop();
      }, THUMBNAIL.renderTimeoutMs);
      this.waiting.set(id, { ok, ko, timer });
      const copy = new Uint8Array(data);
      w.postMessage({ id, type, data: copy, maxPages: PDF.maxPages } satisfies WorkerJob, [copy.buffer]);
    });
  }

  async stop(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    if (w) await w.terminate();
  }
}
