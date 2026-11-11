import { BACKUP } from '@plan/config';
import { randomBytes } from 'node:crypto';

/**
 * Failures of the backup (AP2_BACKUP_ALERTAS): what went wrong, said with codes and object names
 * only. The messages of PostgreSQL may carry row values («Key (email)=(ana@…) already exists»,
 * «Failing row contains …»): they are never stored, logged or shown. What remains is the SQLSTATE,
 * the table, column and constraint names, the operation and a masked primary key.
 */

/** incompatible: the backup cannot take the batch as it is (schema, constraint, data); unreachable: it can, later */
export type FailureKind = 'incompatible' | 'unreachable' | 'failed';

export type FailureCode =
  | 'schema-mismatch'
  | 'constraint'
  | 'data'
  | 'verify-mismatch'
  | 'generation-mismatch'
  | 'capture-missing'
  | 'unreachable'
  | 'conflict'
  | 'cancelled'
  | 'clone-mismatch'
  | 'restore-point-changed'
  | 'restore-invalid'
  | 'restore-objects-missing'
  | 'restore-busy'
  | 'interrupted'
  | 'unknown';

export interface FailureInfo {
  kind: FailureKind;
  code: FailureCode;
  sqlstate: string | null;
  table: string | null;
  column: string | null;
  constraint: string | null;
  /** I · U · D · T */
  operation: string | null;
  /** Masked primary key («user_id=3, node_uid=AbCdEfGh…») */
  record: string | null;
  /** Sequence of the source transaction that could not be copied */
  failedSeq: number | null;
  /** A short, value-free explanation in English (logs and tools; the panel words the code) */
  detail: string | null;
  diagnosticId: string;
}

export const newDiagnosticId = (): string => randomBytes(6).toString('hex');

/** A failure the backup code raises itself, already described */
export class BackupFailure extends Error {
  override name = 'BackupFailure';
  constructor(public readonly info: FailureInfo) {
    super(`${info.code}${info.table ? ` (${info.table}${info.column ? `.${info.column}` : ''})` : ''}${info.detail ? `: ${info.detail}` : ''}`);
  }
}

export function failure(code: FailureCode, kind: FailureKind, extra: Partial<Omit<FailureInfo, 'code' | 'kind' | 'diagnosticId'>> = {}): BackupFailure {
  return new BackupFailure({ kind, code, sqlstate: null, table: null, column: null, constraint: null, operation: null, record: null, failedSeq: null, detail: null, diagnosticId: newDiagnosticId(), ...extra });
}

const NAME = /^[A-Za-z0-9_.$-]{1,64}$/;
const safeName = (v: unknown): string | null => (typeof v === 'string' && NAME.test(v) ? v : null);

const CONNECTION_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE']);

/** Passing failures: connection, server shutting down, too many clients, serialization, deadlock, lock wait */
function isTransientState(state: string): boolean {
  return state.startsWith('08') || state.startsWith('57P') || state === '53300' || state === '40001' || state === '40P01' || state === '55P03' || state === '57014';
}

/** Problems the backup cannot get past by waiting: data (22), constraints (23), schema (42) */
function incompatibleCode(state: string): FailureCode | null {
  if (state.startsWith('23')) return 'constraint';
  if (state.startsWith('22')) return 'data';
  if (state.startsWith('42')) return 'schema-mismatch';
  return null;
}

/** Any error → a value-free description */
export function describeFailure(e: unknown, context: Partial<Pick<FailureInfo, 'table' | 'operation' | 'record' | 'failedSeq'>> = {}): FailureInfo {
  if (e instanceof BackupFailure)
    return { ...e.info, table: e.info.table ?? context.table ?? null, operation: e.info.operation ?? context.operation ?? null, record: e.info.record ?? context.record ?? null, failedSeq: e.info.failedSeq ?? context.failedSeq ?? null };
  const err = (typeof e === 'object' && e !== null ? e : {}) as { code?: unknown; table?: unknown; column?: unknown; constraint?: unknown; errno?: unknown };
  const code = typeof err.code === 'string' ? err.code : '';
  const base = { sqlstate: null, table: context.table ?? null, column: null, constraint: null, operation: context.operation ?? null, record: context.record ?? null, failedSeq: context.failedSeq ?? null, diagnosticId: newDiagnosticId() };
  if (/^[0-9A-Z]{5}$/.test(code)) {
    const fields = { sqlstate: code, table: safeName(err.table) ?? base.table, column: safeName(err.column), constraint: safeName(err.constraint) };
    const inc = incompatibleCode(code);
    if (inc) return { ...base, ...fields, kind: 'incompatible', code: inc, detail: `PostgreSQL error ${code}` };
    if (isTransientState(code)) return { ...base, ...fields, kind: 'unreachable', code: 'unreachable', detail: `PostgreSQL error ${code}` };
    return { ...base, ...fields, kind: 'failed', code: 'unknown', detail: `PostgreSQL error ${code}` };
  }
  if (CONNECTION_CODES.has(code) || /timeout|terminated|connection|socket|ECONN/i.test(e instanceof Error ? e.message : '')) return { ...base, kind: 'unreachable', code: 'unreachable', detail: code || 'connection lost' };
  return { ...base, kind: 'failed', code: 'unknown', detail: e instanceof Error ? e.name : 'error' };
}

/** Key columns whose values are personal or secret (an IP address, a username…): never shown */
const SENSITIVE_KEY = /(^ip$|email|token|username|user_key|hash|endpoint|secret|password)/i;

/** «user_id=3, node_uid=AbCdEfGh…»: numbers as they are, texts cut, personal values hidden */
export function maskKey(keyJson: string | null): string | null {
  if (!keyJson) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(keyJson);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const parts = Object.entries(parsed as Record<string, unknown>).map(([k, v]) => {
    const name = safeName(k) ?? '?';
    if (SENSITIVE_KEY.test(name)) return `${name}=***`;
    if (typeof v === 'number' || typeof v === 'boolean') return `${name}=${String(v)}`;
    if (typeof v === 'string') return `${name}=${v.length > BACKUP.recordPreviewChars ? `${v.slice(0, BACKUP.recordPreviewChars)}…` : v}`;
    return `${name}=…`;
  });
  return parts.join(', ').slice(0, 250) || null;
}

/** For JSON columns and answers: a failure without its diagnostic id duplicated in the message */
export const failureJson = (f: FailureInfo): string => JSON.stringify(f);
