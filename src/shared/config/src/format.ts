/**
 * Format 8 (tasks.yaml) contract values shared by the parser, the exporter, the JSON Schema, the
 * engine and every client: file and delivery limits, parts, priorities, highlight windows, states,
 * recurrences, quantities and the optional private sections. Every value here is part of the file
 * contract documented in data/README.md (AP2_DOC_SCHEMA): change both together.
 */
import { HOUR_MS, MIB } from './units.ts';

/* ───────────── Files, parts and deliveries (AP2_LIMITE_NODOS, AP2_LIMITE_YAML, AP2_YAML_PARTES_*) ───────────── */

export const FILE_LIMITS = {
  /**
   * Admission limit per YAML file, inclusive (AP2_LIMITE_NODOS): applied to a single file AND to
   * every part of a split delivery. Counts the declarations of the file: every step entry, every
   * line, every group and every tab (see countDeclaredNodes); «repeat» instances are not counted here.
   */
  nodesPerFile: 16_384,
  /**
   * Limit of the combined plan after joining the parts, inclusive: every node the plan really has,
   * «repeat» instances (and the milestone of each series) included, plus lines, groups and tabs.
   * Expansions are precomputed and the delivery is refused before they are built.
   */
  planNodes: 1_048_576,
  /** YAML bytes per delivery (AP2_LIMITE_YAML): 64 MiB, the sum of every part, measured in UTF-8 before decoding */
  yamlBytes: 64 * MIB,
  /** Files of one delivery */
  partsMax: 256,
} as const;

/**
 * Editorial output limit given to the assistant (the Word document): it writes at most this many
 * nodes per file and splits the delivery into parts above it (or earlier when it suits the size).
 * Distinct from the admission limit FILE_LIMITS.nodesPerFile (16 384): a part written at the
 * editorial limit always fits the importer.
 */
export const ASSISTANT_NODES_PER_FILE = 10_000;

/** Delivery identifier written in the header and footer of every part: 16 to 64 ASCII letters and digits */
export const DELIVERY_ID_PATTERN = /^[A-Za-z0-9]{16,64}$/;
/** Base name of a part file («<base>.part<index>.yaml») */
export const PART_FILE_PATTERN = /^(.+)\.part0*([1-9]\d{0,5})\.ya?ml$/i;

/* ───────────── Priorities (AP2_PRIORIDAD_EDITAR, AP2_PRIORIDAD_DESTACAR) ───────────── */

/** Priority of a line or a step, from the most to the least important (YAML values, always English) */
export const PRIORITY_LEVELS = ['very_high', 'high', 'normal', 'low'] as const;
export type Priority = (typeof PRIORITY_LEVELS)[number];
/** A line without priority is «normal»; a step without priority inherits the priority of its line */
export const DEFAULT_PRIORITY: Priority = 'normal';

/**
 * A pending event is highlighted from this many hours of elapsed time before its effective start,
 * inclusive at the exact start of the window (168 h = one week). Independent of overdue rules.
 */
export const PRIORITY_HIGHLIGHT_HOURS: Readonly<Record<Priority, number>> = {
  very_high: 168,
  high: 48,
  normal: 24,
  low: 6,
};

/* ───────────── Progress states (AP2_HACIENDO_MODELO, AP2_CANCELAR_NODO, AP2_FORZAR_ESTADO) ───────────── */

/** Persisted progress of a step (the availability is computed apart: requirements, time, branches, blocks) */
export const PROGRESS_STATUSES = ['pending', 'doing', 'done', 'cancelled', 'failed'] as const;
export type ProgressStatus = (typeof PROGRESS_STATUSES)[number];

/**
 * Classification of every event and node in every view (owner's request «Eventos y diagrama»).
 * Exactly one category per event; the precedence is the order of this list (see classifyEvent).
 */
export const EVENT_CATEGORIES = ['done', 'failed', 'cancelled', 'off_route', 'time_conflict', 'doing', 'waiting', 'todo'] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

/** The Steps panel leaves out the events that stay blocked for longer than this (three days) */
export const BLOCKED_LONG_MS = 72 * HOUR_MS;

/* ───────────── Decisions (AP2_DEC_RUTAS_MODELO, AP2_DEC_DESCARTAR_MODELO) ───────────── */

export const DECISION_SELECTIONS = ['single', 'multiple'] as const;
export type DecisionSelection = (typeof DECISION_SELECTIONS)[number];

/* ───────────── Blocking events and XOR groups (AP2_BLOQUEO_MODELO) ───────────── */

/**
 * How a blocking event becomes active: «doing» (from the moment it enters «doing» until it leaves
 * it) or «window» (its confirmed scheduled range [from, to)).
 */
export const BLOCK_ACTIVATIONS = ['doing', 'window'] as const;
export type BlockActivation = (typeof BLOCK_ACTIVATIONS)[number];
/** Key of an XOR (exclusive) group: same rules as a tab key */
export const EXCLUSIVE_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
export const EXCLUSIVE_KEY_MAX = 32;

/* ───────────── Groups (AP2_SUBOBJ_MODELO) ───────────── */

export const GROUP_LIMITS = {
  /** Groups of a plan (boxes and sub-boxes) */
  groups: 10_000,
  /** Levels of nesting (a box, its sub-box, theirs…) */
  depth: 16,
  name: 300,
} as const;

/* ───────────── Retry loops (AP2_BUCLE_SALIDA) ───────────── */

export const RETRY_LIMITS = {
  /** Attempts of one retry loop when the plan does not say (bounded work per execution) */
  defaultMaxAttempts: 100,
  maxAttempts: 10_000,
} as const;

/* ───────────── Recurrences and count goals (AP2_REC_MODELO, AP2_MATH_CUENTAS) ───────────── */

export const RECURRENCE_LIMITS = {
  /** Occurrences produced by one expansion request (a calendar range): bounded work */
  occurrencesPerQuery: 20_000,
  /** Exceptions (moved or cancelled occurrences) of one series */
  exceptions: 5_000,
  /** Largest «count» of a series */
  count: 100_000,
  /** Largest n (and m) of a goal «n successes in m opportunities» */
  goalMax: 10_000,
} as const;

/* ───────────── Quantities and money (AP2_PARCIAL_MODELO, AP2_DINERO_MODELO) ───────────── */

export const QUANTITY_LIMITS = {
  /** Unit of a quantity («km», «páginas»…) */
  unit: 40,
  /** Largest absolute value of a quantity */
  max: 1e12,
  /** Decimal places kept */
  decimals: 6,
  /** Contributions recorded on one step */
  contributions: 10_000,
} as const;

export const MONEY_LIMITS = {
  /** Largest amount in minor units (keeps the integer arithmetic exact: < 2^53) */
  maxMinor: 9_000_000_000_000_000,
  /** Ledger entries recorded on one step */
  entries: 10_000,
} as const;

/** ISO 4217 currency code */
export const CURRENCY_PATTERN = /^[A-Z]{3}$/;

/* ───────────── Private sections of a full export (owner's request «Compartidos, notas, YAML y Word») ───────────── */

export const PRIVATE_LIMITS = {
  shares: 1_000,
  notes: 1_000,
  objects: 100_000,
} as const;
