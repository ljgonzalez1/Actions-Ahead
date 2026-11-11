import { ACK } from '@plan/config';
import type { FastifyRequest } from 'fastify';
import type { ServerConfig } from '../config/env.ts';
import { AppError } from './errors.ts';

/**
 * Acknowledgement deadlines. A client gives up on a change after its timeout (header
 * «X-Ack-Timeout», ms; at most the configured one) and tells the person it was not made, so the
 * API must never commit it later: every change checks its deadline before committing (and the
 * transaction is rolled back when it passed). The API keeps a margin for the trip back.
 */

export type ChangeSize = 'minor' | 'major';

export const ackTimeout = () => new AppError(504, 'ack-timeout', 'The change could not be confirmed in time, so it was not applied');

export class Deadline {
  constructor(public readonly at: number) {}

  remaining(): number {
    return this.at - Date.now();
  }

  /** Throws when the deadline passed (the caller's transaction is rolled back) */
  check(): void {
    if (Date.now() > this.at) throw ackTimeout();
  }
}

/**
 * The deadline of a change. A change sent with an identifier (X-Op-Id: the app asks for its result
 * when the answer is late or lost) gets the window of flexibility on top (OPS_FLEX_MS, 10 s by
 * default) before it fails; the app keeps asking for that long (OPS_POLL_WINDOW_MS).
 */
export function deadlineFor(req: FastifyRequest, cfg: ServerConfig, size: ChangeSize): Deadline {
  const max = size === 'minor' ? cfg.ack.minorMs : cfg.ack.majorMs;
  const asked = Number.parseInt(String(req.headers['x-ack-timeout'] ?? ''), 10);
  const timeout = Number.isFinite(asked) && asked > 0 ? Math.min(asked, max) : max;
  const flex = req.opId ? cfg.ops.flexMs : 0;
  return new Deadline(Date.now() + Math.max(ACK.minMs / 2, timeout + flex - ACK.serverMarginMs));
}
