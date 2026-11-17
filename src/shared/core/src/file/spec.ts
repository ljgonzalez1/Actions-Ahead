import { BLOCK_ACTIVATIONS, DECISION_SELECTIONS, FILE_LIMITS, FORMAT_VERSION, GROUP_LIMITS, LINE_PRIORITIES, NAMED_COLORS, PLAN_LIMITS, PRIORITY_LEVELS, PROGRESS_STATUSES, RETRY_LIMITS, TAB_ICONS } from '@plan/config';
import { CONTRIBUTION_SPEC, QUANTITY_SPEC } from '../quantity/quantity.ts';
import { MONEY_ENTRY_SPEC, MONEY_SPEC } from '../quantity/money.ts';
import { RECURRENCE_SPEC } from '../recurrence/spec.ts';
import { PRIVATE_SPEC } from './private.ts';

/**
 * Specification of tasks.yaml (the plan format). One source for the reader and the JSON Schema.
 *
 * The file is plain, systematic YAML: keys and fixed values (types, priorities, units, operators…)
 * are always written in English, exactly as specified here. Names, descriptions and other texts
 * may be in any language.
 *
 * `aliases` and `enumAliases` do NOT appear in the JSON Schema and are never accepted: they only
 * let the reader explain a rejection («nombre» is not a key: did you mean «title»?). They list
 * synonyms, keys in other languages and typical mistakes. Keys are compared without accents or
 * case and with «_» instead of spaces or dashes, so aliases are written in that form.
 */

export type Spec =
  /** `fixed`: a constant (the version of the format), kept as written and never adapted: the builder reports any other value */
  | { kind: 'string'; desc: string; enum?: readonly string[]; enumAliases?: Readonly<Record<string, string>>; examples?: readonly string[]; fixed?: boolean }
  | { kind: 'number'; desc: string; min?: number; max?: number; integer?: boolean }
  | { kind: 'boolean'; desc: string }
  | { kind: 'date'; desc: string; examples?: readonly string[] }
  | { kind: 'duration'; desc: string; examples?: readonly string[] }
  | { kind: 'req'; desc: string; examples?: readonly string[] }
  | { kind: 'id'; desc: string }
  | { kind: 'uid'; desc: string }
  | { kind: 'idList'; desc: string }
  | { kind: 'object'; desc: string; fields: Record<string, Spec>; required?: readonly string[]; title?: string; aliases?: Readonly<Record<string, string>> }
  | { kind: 'list'; desc: string; of: Spec }
  | { kind: 'map'; desc: string; of: Spec; keyDesc?: string }
  | { kind: 'union'; desc: string; of: readonly Spec[] }
  | { kind: 'any'; desc: string };

export type ObjectSpec = Extract<Spec, { kind: 'object' }>;

const str = (desc: string, extra: { enum?: readonly string[]; enumAliases?: Record<string, string>; examples?: readonly string[] } = {}): Spec => ({ kind: 'string', desc, ...extra });
const bool = (desc: string): Spec => ({ kind: 'boolean', desc });
const date = (desc: string, examples?: readonly string[]): Spec => ({ kind: 'date', desc, examples });

export { FORMAT_VERSION };

export const STEP_TYPES = ['task', 'wait', 'decision', 'milestone', 'document', 'uncertainty', 'note', 'junction'] as const;
export type StepType = (typeof STEP_TYPES)[number];
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export const TIMELINE_KINDS = ['context', 'event', 'deadline'] as const;
/**
 * full (default): the file is the whole plan (create or replace) · update (REQ_UPDATE_NO_DELETE):
 * the elements of the file are created or changed by uid (or key); an element ABSENT from the file is
 * kept, never deleted: deleting needs an explicit entry of «delete».
 */
export const UPLOAD_MODES = ['full', 'update'] as const;
export type UploadMode = (typeof UPLOAD_MODES)[number];
/** Kinds of element an explicit deletion (`delete:` of an update) can name */
export const DELETE_KINDS = ['step', 'line', 'group', 'tab'] as const;
export type DeleteKind = (typeof DELETE_KINDS)[number];
export { LINE_PRIORITIES, PRIORITY_LEVELS };

/** Aliases of the priority values (to explain a rejection: «alta» is not a value, «high» is) */
export const PRIORITY_ALIASES: Readonly<Record<string, string>> = {
  muy_alta: 'very_high', muito_alta: 'very_high', tres_haute: 'very_high', highest: 'very_high', urgent: 'very_high', urgente: 'very_high', critical: 'very_high', critica: 'very_high', top: 'very_high', veryhigh: 'very_high',
  alta: 'high', haute: 'high', prioritaria: 'high', prioritario: 'high', important: 'high', importante: 'high',
  media: 'normal', medium: 'normal', default: 'normal', regular: 'normal', moyenne: 'normal', normale: 'normal',
  baja: 'low', basse: 'low', baixa: 'low', lowest: 'low', minor: 'low', secondary: 'low', secundaria: 'low', secundario: 'low', optional: 'low', opcional: 'low', nice_to_have: 'low',
};

/** Synonyms of the step type */
export const TYPE_ALIASES: Readonly<Record<string, StepType>> = {
  action: 'task', todo: 'task', activity: 'task', appointment: 'task', meeting: 'task', call: 'task', payment: 'task', event: 'task',
  tarea: 'task', paso: 'task', accion: 'task', actividad: 'task', tramite: 'task', reunion: 'task', cita: 'task', evento: 'task',
  waiting: 'wait', response: 'wait', pending: 'wait', espera: 'wait', esperar: 'wait', respuesta: 'wait',
  choice: 'decision', choose: 'decision', question: 'decision', branch: 'decision', eleccion: 'decision', decidir: 'decision', opcion: 'decision',
  goal: 'milestone', result: 'milestone', outcome: 'milestone', end: 'milestone', hito: 'milestone', meta: 'milestone', resultado: 'milestone', fin: 'milestone',
  doc: 'document', certificate: 'document', form: 'document', paper: 'document', documento: 'document', certificado: 'document', formulario: 'document',
  risk: 'uncertainty', unknown: 'uncertainty', doubt: 'uncertainty', cloud: 'uncertainty', incertidumbre: 'uncertainty', duda: 'uncertainty', riesgo: 'uncertainty',
  comment: 'note', info: 'note', reminder: 'note', nota: 'note', comentario: 'note', aviso: 'note',
  merge: 'junction', sync: 'junction', join: 'junction', union: 'junction', cruce: 'junction', sincronizacion: 'junction',
};

const UID_DESC =
  'Internal identifier: exactly 64 random characters [A-Za-z0-9]. Never change it: it is the identity of the element in the database. For a new element, generate a new one (or omit it: the app generates it).';

const DATE_EX = ['2026-11-04', '2026-11-04 11:30', 'APPT - 1 h', 'FORM + 8 bd', 'BOOK.value - 10 d', 'SEND.done + 4 w', 'start + 2 mo', 'WAIT.auto | SEND.done + 3 w'];

const RANGE_ALIASES = { desde: 'from', start: 'from', inicio: 'from', begin: 'from', hasta: 'to', end: 'to', until: 'to', fin: 'to', a: 'to' };

const LINK: Spec = {
  kind: 'union',
  desc: 'Link: an address (https://…) or {text, url}',
  of: [
    str('Address (https://…, mailto:…, tel:…)'),
    {
      kind: 'object',
      desc: 'Link with text',
      fields: { text: str('Visible text'), url: str('Address (https://…, mailto:…, tel:…)') },
      required: ['url'],
      aliases: { label: 'text', title: 'text', name: 'text', texto: 'text', titulo: 'text', href: 'url', link: 'url', enlace: 'url', direccion: 'url' },
    },
  ],
};

export const OPTION_SPEC: ObjectSpec = {
  kind: 'object',
  desc: 'Option of a decision',
  fields: {
    name: str('Name of the option (used in «requires: DECISION=«Option»»)'),
    note: str('Explanation of the option'),
    expires: date('After this date the option can no longer be chosen (unless chosen before)', DATE_EX),
    detour: bool('Detour: choosing it does NOT discard the other branches (they wait). Default: automatic for branches of a loop'),
  },
  aliases: {
    id: 'name', label: 'name', title: 'name', text: 'name', option: 'name', nombre: 'name', titulo: 'name', texto: 'name', opcion: 'name', etiqueta: 'name',
    description: 'note', detail: 'note', nota: 'note', descripcion: 'note', detalle: 'note',
    deadline: 'expires', until: 'expires', expiry: 'expires', vence: 'expires', hasta: 'expires', plazo: 'expires',
    exception: 'detour', temporary: 'detour', desvio: 'detour', excepcion: 'detour',
  },
};

const RANGE: Spec = {
  kind: 'object',
  desc: 'Scheduled range',
  fields: { from: date('Start of the range', DATE_EX), to: date('End of the range', DATE_EX) },
  required: ['from'],
  aliases: RANGE_ALIASES,
};

/**
 * An item of a checklist: its text, or { id, text, done, items }. One spec per level (the last
 * level has no sub-items), so the depth is limited by the format itself.
 */
function checklistItem(levels: number): Spec {
  const fields: Record<string, Spec> = {
    id: { kind: 'string', desc: 'Short key of the item, unique in its step (kept by the app: its progress refers to it)' },
    text: str('Text of the item'),
    done: bool('Done (progress, like «state»)'),
  };
  if (levels > 1) fields['items'] = { kind: 'list', desc: 'Sub-items', of: checklistItem(levels - 1) };
  return {
    kind: 'union',
    desc: 'Item of the checklist',
    of: [
      str('Text of the item'),
      { kind: 'object', desc: 'Item of the checklist', title: 'Checklist item', fields, required: ['text'], aliases: { title: 'text', name: 'text', label: 'text', texto: 'text', checked: 'done', completed: 'done', hecho: 'done', subitems: 'items', children: 'items', sub: 'items', subelementos: 'items', key: 'id' } },
    ],
  };
}

const STATUS_ALIASES: Readonly<Record<string, string>> = {
  todo: 'pending', to_do: 'pending', open: 'pending', pendiente: 'pending', por_hacer: 'pending', sin_hacer: 'pending',
  in_progress: 'doing', started: 'doing', working: 'doing', haciendo: 'doing', en_curso: 'doing', iniciado: 'doing', en_progreso: 'doing',
  completed: 'done', complete: 'done', finished: 'done', hecho: 'done', hecha: 'done', listo: 'done', completado: 'done', terminado: 'done',
  canceled: 'cancelled', cancelado: 'cancelled', cancelada: 'cancelled', anulado: 'cancelled',
  fail: 'failed', fallido: 'failed', fallida: 'failed', fallo: 'failed',
};

/** Result of one occurrence of a recurring step (progress, REQ_RECURRENCE_COMPLETION) */
export const OCCURRENCE_STATE_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Occurrence result',
  desc: 'Result of one occurrence, identified by its ORIGINAL local start (its key; moving it keeps the key)',
  required: ['key', 'status'],
  fields: {
    key: str('Original local start of the occurrence («2026-11-09 07:00», or the day of an all-day series)', { examples: ['2026-11-09 07:00', '2026-11-09'] }),
    status: str('Result', { enum: PROGRESS_STATUSES, enumAliases: STATUS_ALIASES }),
    at: date('When it happened', ['2026-11-09 07:40']),
  },
  aliases: { original: 'key', occurrence: 'key', ocurrencia: 'key', clave: 'key', estado: 'status', state: 'status', result: 'status', resultado: 'status', fecha: 'at', when: 'at', cuando: 'at' },
};

/** One attempt of a retry loop (progress, REQ_LOOP_EXIT) */
export const ATTEMPT_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Attempt',
  desc: 'One attempt of a retry loop (the history is kept)',
  required: ['n', 'outcome'],
  fields: {
    n: { kind: 'number', desc: 'Number of the attempt (1, 2, 3…)', integer: true, min: 1, max: RETRY_LIMITS.maxAttempts },
    outcome: str('Result of the attempt', { enum: ['failed', 'done', 'cancelled'], enumAliases: { fallido: 'failed', fail: 'failed', hecho: 'done', ok: 'done', success: 'done', cancelado: 'cancelled', canceled: 'cancelled' } }),
    at: date('When', ['2026-11-09 07:40']),
  },
  aliases: { number: 'n', numero: 'n', intento: 'n', attempt: 'n', result: 'outcome', resultado: 'outcome', status: 'outcome', estado: 'outcome', fecha: 'at', when: 'at' },
};

/** Retry loop on the same step with a reachable exit (REQ_LOOP_EXIT) */
export const RETRY_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Retry loop',
  desc: 'Retry the same step until it succeeds: a failed attempt keeps it pending for the next one (history kept). Needs an exit: «exit» (the steps it continues to, which require it) and/or «until» (a condition that completes it)',
  fields: {
    exit: { kind: 'idList', desc: 'Steps it continues to when it succeeds (each must require this step)' },
    until: { kind: 'req', desc: 'Exit by condition: when it holds, the step completes by itself (it cannot depend on what comes after the step)', examples: ['APROBADO', 'OFERTA=«Sí»'] },
    max_attempts: { kind: 'number', desc: `Attempts allowed (default ${RETRY_LIMITS.defaultMaxAttempts}, at most ${RETRY_LIMITS.maxAttempts}); past them the step fails`, integer: true, min: 1, max: RETRY_LIMITS.maxAttempts },
  },
  // oxlint-disable-next-line unicorn/no-thenable -- «then» is an alias of «exit» in a file, not a promise
  aliases: { exits: 'exit', salida: 'exit', salidas: 'exit', next: 'exit', then: 'exit', continua: 'exit', hasta: 'until', condition: 'until', condicion: 'until', when: 'until', max: 'max_attempts', attempts: 'max_attempts', intentos: 'max_attempts', maximo: 'max_attempts', max_intentos: 'max_attempts' },
};

/** Blocking event (REQ_BLOCKING_MODEL): while it is active it blocks the actions of its targets */
export const BLOCKS_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Blocking event',
  desc: 'While this step is active it blocks the actions of other lines or steps (no manual decision). Active: «when: doing» from entering doing until leaving it; «when: window» inside its confirmed range [from, to). A future, cancelled or finished event blocks nothing; the event itself stays available to finish or cancel it',
  required: ['targets'],
  fields: {
    targets: { kind: 'idList', desc: 'Keys of the lines and steps it blocks' },
    reason: str('Reason shown on the blocked steps'),
    when: str('Activation: doing (default for steps without a range) or window (default for steps with a range {from, to})', { enum: BLOCK_ACTIVATIONS, enumAliases: { haciendo: 'doing', progress: 'doing', active: 'doing', ventana: 'window', range: 'window', rango: 'window', schedule: 'window' } }),
  },
  aliases: { target: 'targets', destinos: 'targets', destino: 'targets', lines: 'targets', steps: 'targets', lineas: 'targets', pasos: 'targets', motivo: 'reason', razon: 'reason', why: 'reason', cuando: 'when', activation: 'when', activacion: 'when' },
};

export const STEP_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Step',
  desc: 'A step of a line',
  required: ['id', 'title'],
  fields: {
    uid: { kind: 'uid', desc: UID_DESC },
    id: { kind: 'id', desc: 'Short unique key (UPPERCASE letters, digits and _) used to refer to the step from other steps' },
    type: str('Kind of step (default: task)', { enum: STEP_TYPES, enumAliases: TYPE_ALIASES }),
    title: str('Name of the step'),
    label: str('Short text in the diagram (may contain line breaks). Default: the title'),
    description: str('Long explanation (step details)'),
    tags: { kind: 'list', desc: 'Tags to filter by (short words)', of: str('Tag') },
    requires: {
      kind: 'req',
      desc: 'What must be done before. Text («A and (B or C)», «DEC=«Option»»), list (all) or object {all | any | step}',
      examples: ['FORM', 'PAYMENT and SIGNATURE', 'OFFER_A or OFFER_B', 'CHOOSE=«Yes»', 'none'],
    },
    suggested: { kind: 'idList', desc: 'Recommended order (dotted edge): does not block' },
    shared_with: { kind: 'idList', desc: 'Other lines this step belongs to (it counts in them and shows their colors)' },
    options: {
      kind: 'union',
      desc: 'Decisions only: options (list, or map name → details)',
      of: [
        { kind: 'list', desc: 'List of options', of: { kind: 'union', desc: 'Option', of: [str('Name of the option'), OPTION_SPEC] } },
        { kind: 'map', desc: 'Map option → details', keyDesc: 'Name of the option', of: { kind: 'union', desc: 'Details', of: [OPTION_SPEC, { kind: 'any', desc: 'empty' }] } },
      ],
    },
    date: { kind: 'union', desc: 'When it happens: date, date and time, expression, or range {from, to}', of: [date('Scheduled date', DATE_EX), RANGE] },
    duration: { kind: 'duration', desc: 'Duration of the activity (the end is date + duration)', examples: ['90 min', '2 h', '3 d'] },
    not_before: date('Cannot be done before this date', DATE_EX),
    due: date('Soft deadline: when it passes the step is «late», but it is not blocked', DATE_EX),
    deadline: date('Hard deadline: when it passes without completion, the step fails and so does everything depending on it', DATE_EX),
    auto_complete: date('Waits only: completes by itself on this date', DATE_EX),
    expected: {
      kind: 'union',
      desc: 'Waits only: window in which the answer may arrive {from, to}. The app flags the risk when a late answer would break something',
      of: [
        { kind: 'object', desc: 'Window', fields: { from: date('From', DATE_EX), to: date('To', DATE_EX) }, aliases: RANGE_ALIASES },
        date('Window in one text («X + 5 bd to X + 10 bd» or «2026-12-01 to 2026-12-10»)'),
      ],
    },
    validity: { kind: 'duration', desc: 'Validity from completion (warns when it expires)', examples: ['3 mo', '1 y'] },
    input: {
      kind: 'union',
      desc: 'Asks for a date when the step is checked: object, or just the name of the value',
      of: [
        {
          kind: 'object',
          desc: 'Value to enter',
          required: ['label'],
          fields: {
            type: str('Kind of value', { enum: ['date'], enumAliases: { fecha: 'date', datetime: 'date', day: 'date' } }),
            label: str('Name of the value'),
            required: bool('When true, the step cannot be checked without it'),
            min: date('Earliest date', DATE_EX),
            max: date('Latest date', DATE_EX),
            help: str('Help text'),
          },
          aliases: {
            tipo: 'type', name: 'label', title: 'label', question: 'label', etiqueta: 'label', nombre: 'label', pregunta: 'label',
            mandatory: 'required', obligatoria: 'required', obligatorio: 'required',
            minimum: 'min', from: 'min', maximum: 'max', to: 'max', ayuda: 'help', description: 'help', descripcion: 'help',
          },
        },
        str('Name of the value (e.g. "Appointment date")'),
        bool('true = ask for a date'),
      ],
    },
    repeat: {
      kind: 'union',
      desc: 'Series: creates several instances of the step (ID_1, ID_2…). The step becomes a milestone that requires the whole series',
      of: [
        {
          kind: 'object',
          desc: 'Series',
          required: ['times'],
          fields: {
            times: { kind: 'number', desc: 'Number of instances', integer: true, min: 1, max: PLAN_LIMITS.repeatTimes },
            every: { kind: 'duration', desc: 'Spacing between instances (shifts all their dates)', examples: ['1 w', '2 bd'] },
            chained: bool('Each instance requires the previous one (default: true)'),
            title: str('Title of each instance; {n} = number, {total} = count', { examples: ['Session {n} of {total}'] }),
          },
          aliases: {
            n: 'times', count: 'times', total: 'times', veces: 'times', cantidad: 'times',
            interval: 'every', frequency: 'every', cada: 'every', intervalo: 'every',
            chain: 'chained', sequential: 'chained', en_cadena: 'chained', cadena: 'chained',
            name: 'title', titulo: 'title', nombre: 'title',
          },
        },
        { kind: 'number', desc: 'Number of instances', integer: true, min: 1, max: PLAN_LIMITS.repeatTimes },
      ],
    },
    restarts: { kind: 'id', desc: 'Loop: when this step is completed, the plan goes back to the given step and restarts everything in between' },
    annotates: { kind: 'id', desc: 'Notes only: the step this note accompanies' },
    blocked: { kind: 'union', desc: 'Manual block: true or the reason', of: [bool('Blocked'), str('Reason of the block')] },
    blocked_if: { kind: 'req', desc: 'Conditional block: blocked while the expression holds. Accepts «not»: "A and not B" blocks from when A is done until B is' },
    address: str('Physical address (offered to open in a map)'),
    links: { kind: 'list', desc: 'Links of the step', of: LINK },
    contacts: { kind: 'list', desc: 'E-mails, phones or other contacts', of: str('Contact') },
    checklist: { kind: 'list', desc: `Optional checklist: items to tick before the step can be completed, with sub-items up to ${PLAN_LIMITS.checklistDepth} levels`, of: checklistItem(PLAN_LIMITS.checklistDepth) },
    state: {
      kind: 'union',
      desc: 'Declared progress: applied to the database whenever this declaration changes (the availability is computed: requirements, time, branches, blocks)',
      of: [
        str('pending, doing, done, cancelled or failed (decisions: the chosen option)', { examples: ['done', 'pending', 'doing', 'cancelled'] }),
        {
          kind: 'object',
          desc: 'Detailed progress',
          fields: {
            status: str('Progress: pending, doing (started), done, cancelled (by the person) or failed (marked as failed)', { enum: PROGRESS_STATUSES, enumAliases: STATUS_ALIASES }),
            done: bool('Shorthand: true = status done, false = status pending'),
            at: date('When it was done, cancelled or failed (for dates depending on «STEP.done»)', ['2026-11-03', '2026-11-03 10:00']),
            started_at: date('When it entered «doing»', ['2026-11-02 09:00']),
            choice: { kind: 'union', desc: 'Chosen option (single decisions); null to reopen', of: [str('Option'), { kind: 'any', desc: 'null' }] },
            chosen: { kind: 'list', desc: 'Chosen options (decisions with «selection: multiple»)', of: str('Option') },
            discarded: { kind: 'list', desc: 'Discarded options: never chosen; discarding never closes the decision', of: str('Option') },
            closed: bool('Decisions with «selection: multiple»: the selection is complete (the decision is done)'),
            value: { kind: 'union', desc: 'Entered value (input); null to clear', of: [str('Value'), { kind: 'any', desc: 'null' }] },
            achieved: { kind: 'number', desc: 'Quantity achieved so far (shorthand of one contribution)', min: 0 },
            contributions: { kind: 'list', desc: 'Contributions to the quantity of the step', of: CONTRIBUTION_SPEC },
            money: { kind: 'list', desc: 'Money ledger of the step: available, reserved, paid (confirmed) and expected', of: MONEY_ENTRY_SPEC },
            occurrences: { kind: 'list', desc: 'Results of the occurrences of a recurring step', of: OCCURRENCE_STATE_SPEC },
            attempts: { kind: 'list', desc: 'Attempts of a retry loop (history)', of: ATTEMPT_SPEC },
          },
          aliases: {
            estado: 'status', state: 'status', progress: 'status', avance: 'status',
            completed: 'done', checked: 'done', hecho: 'done', completado: 'done',
            when: 'at', date: 'at', done_at: 'at', fecha: 'at', cuando: 'at',
            started: 'started_at', start: 'started_at', start_at: 'started_at', inicio: 'started_at', comenzado: 'started_at', iniciado: 'started_at',
            option: 'choice', eleccion: 'choice', opcion: 'choice',
            options: 'chosen', choices: 'chosen', elegidas: 'chosen', elegidos: 'chosen', selected: 'chosen', seleccionadas: 'chosen',
            discards: 'discarded', descartadas: 'discarded', descartados: 'discarded', rejected: 'discarded',
            complete: 'closed', cerrada: 'closed', cerrado: 'closed', final: 'closed',
            entered: 'value', valor: 'value', dato: 'value',
            logrado: 'achieved', conseguido: 'achieved', progress_amount: 'achieved', current: 'achieved', actual: 'achieved',
            aportes: 'contributions', contribuciones: 'contributions', entries: 'contributions',
            dinero: 'money', ledger: 'money', pagos: 'money',
            ocurrencias: 'occurrences', instances: 'occurrences',
            intentos: 'attempts', tries: 'attempts',
          },
        },
      ],
    },
    /* ── (the plan format) ── */
    priority: str('Priority of the step (default: the priority of its line). very_high, high, normal or low', { enum: PRIORITY_LEVELS, enumAliases: PRIORITY_ALIASES }),
    group: { kind: 'id', desc: 'Key of the group (box) the step belongs to (see «groups»). Containment only: it is not a requirement' },
    selection: str('Decisions only: single (default: one route) or multiple (several routes can be chosen)', {
      enum: DECISION_SELECTIONS,
      enumAliases: { one: 'single', unica: 'single', simple: 'single', una: 'single', many: 'multiple', multiple_choice: 'multiple', varias: 'multiple', multiples: 'multiple', multi: 'multiple' },
    }),
    quantity: QUANTITY_SPEC,
    money: MONEY_SPEC,
    recurrence: RECURRENCE_SPEC,
    retry: RETRY_SPEC,
    blocks: BLOCKS_SPEC,
    exclusive: { kind: 'id', desc: 'Key of an XOR (exclusive) group: at most one of its steps is active (doing, or inside its confirmed range) at a time; the others wait' },
  },
  aliases: {
    uuid: 'uid', guid: 'uid', key: 'id', code: 'id', clave: 'id', identificador: 'id',
    kind: 'type', tipo: 'type', clase: 'type',
    name: 'title', titulo: 'title', nombre: 'title', task: 'title', tarea: 'title',
    text: 'label', short: 'label', short_text: 'label', diagram_text: 'label', texto: 'label', rotulo: 'label',
    details: 'description', detail: 'description', notes: 'description', desc: 'description', descripcion: 'description', detalle: 'description', notas: 'description', nota: 'description',
    tag: 'tags', categories: 'tags', etiquetas: 'tags', etiqueta: 'tags',
    require: 'requires', requirements: 'requires', depends_on: 'requires', dependencies: 'requires', after: 'requires', prerequisites: 'requires',
    requiere: 'requires', requisitos: 'requires', depende_de: 'requires', dependencias: 'requires', prerrequisitos: 'requires',
    suggest: 'suggested', recommended: 'suggested', soft: 'suggested', sugerido: 'suggested', sugerencia: 'suggested', recomendado: 'suggested',
    shared: 'shared_with', share_with: 'shared_with', also_in: 'shared_with', also_lines: 'shared_with', compartido_con: 'shared_with', compartida_con: 'shared_with', compartir_con: 'shared_with',
    choices: 'options', alternatives: 'options', opciones: 'options', alternativas: 'options',
    when: 'date', scheduled: 'date', schedule: 'date', datetime: 'date', fecha: 'date', cuando: 'date', programado: 'date',
    length: 'duration', duracion: 'duration', dura: 'duration',
    notbefore: 'not_before', available_from: 'not_before', from_date: 'not_before', no_antes_de: 'not_before', a_partir_de: 'not_before', desde: 'not_before',
    due_date: 'due', target: 'due', soft_deadline: 'due', plazo: 'due', fecha_objetivo: 'due',
    hard_deadline: 'deadline', expires: 'deadline', limit: 'deadline', vence: 'deadline', fecha_limite: 'deadline', vencimiento: 'deadline',
    auto: 'auto_complete', autocomplete: 'auto_complete', completes_on: 'auto_complete', autocompletar: 'auto_complete', auto_completar: 'auto_complete',
    expected_window: 'expected', response_window: 'expected', window: 'expected', respuesta_esperada: 'expected', ventana: 'expected',
    valid_for: 'validity', validez: 'validity', vigencia: 'validity',
    ask_date: 'input', prompt: 'input', entrada: 'input', dato: 'input', pedir_fecha: 'input',
    series: 'repeat', repeats: 'repeat', repetir: 'repeat', serie: 'repeat',
    restart: 'restarts', loop_to: 'restarts', back_to: 'restarts', reinicia: 'restarts', vuelve_a: 'restarts',
    annotate: 'annotates', note_for: 'annotates', anota: 'annotates',
    block: 'blocked', bloqueado: 'blocked', bloqueo: 'blocked',
    block_if: 'blocked_if', blocked_while: 'blocked_if', bloqueado_si: 'blocked_if', bloqueado_mientras: 'blocked_if',
    location: 'address', place: 'address', direccion: 'address', lugar: 'address', ubicacion: 'address',
    urls: 'links', link: 'links', enlaces: 'links', enlace: 'links',
    contact: 'contacts', phone: 'contacts', email: 'contacts', contactos: 'contacts', telefono: 'contacts', correo: 'contacts',
    check_list: 'checklist', checklists: 'checklist', todo: 'checklist', to_do: 'checklist', subtasks: 'checklist', lista: 'checklist', lista_de_verificacion: 'checklist', pendientes: 'checklist',
    status: 'state', estado: 'state',
    prioridad: 'priority', importance: 'priority', importancia: 'priority', priorite: 'priority', prioridade: 'priority',
    box: 'group', caja: 'group', grupo: 'group', parent: 'group', subobjective_of: 'group',
    mode: 'selection', seleccion: 'selection', cardinality: 'selection', cardinalidad: 'selection', select: 'selection',
    amount: 'quantity', cantidad: 'quantity', meta_cantidad: 'quantity', parcial: 'quantity',
    payment: 'money', pago: 'money', dinero: 'money', importe: 'money', monto: 'money',
    recurring: 'recurrence', recurrencia: 'recurrence', rutina: 'recurrence', routine: 'recurrence', periodic: 'recurrence',
    reintento: 'retry', reintentar: 'retry', retries: 'retry', loop: 'retry', bucle: 'retry',
    bloquea: 'blocks', blocking: 'blocks', bloqueo_de: 'blocks', gate: 'blocks', compuerta: 'blocks',
    xor: 'exclusive', exclusivo: 'exclusive', exclusiva: 'exclusive', mutex: 'exclusive',
  },
};

const COLOR_SPEC: Spec = {
  kind: 'union',
  desc: 'Optional color (otherwise derived from the uid): hue 0–360, "#rrggbb" or an English color name',
  of: [{ kind: 'number', desc: 'OKLCH hue 0–360', min: 0, max: 360 }, str('Color', { examples: ['#e53935', 'blue', ...Object.keys(NAMED_COLORS).slice(0, 4)] })],
};

export const LINE_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Line',
  desc: 'Line of steps (an area of the plan with its own color and goal)',
  required: ['id', 'name', 'goal'],
  fields: {
    uid: { kind: 'uid', desc: UID_DESC },
    id: { kind: 'id', desc: 'Short key of the line (2 to 6 UPPERCASE letters or digits)' },
    name: str('Name of the line'),
    description: str('Description'),
    goal: { kind: 'id', desc: 'Step that completes the line when it is completed' },
    order: { kind: 'number', desc: 'Column position (1 = first on the left). Without order: alphabetical by key', integer: true, min: 0, max: PLAN_LIMITS.lines },
    color: COLOR_SPEC,
    priority: str('Priority of the line (default: normal): very_high, high, normal or low. Its steps without a priority of their own inherit it', { enum: LINE_PRIORITIES, enumAliases: PRIORITY_ALIASES }),
    tabs: { kind: 'idList', desc: 'Keys of the tabs this line belongs to (every line is always in the main tab too)' },
    archived: bool('The line is archived (kept, hidden from the diagram)'),
    cancelled: bool('The line is cancelled (it will not be done; what depends on it cannot be met)'),
    steps: { kind: 'list', desc: 'Steps of the line (order does not matter)', of: STEP_SPEC },
  },
  aliases: {
    uuid: 'uid', key: 'id', code: 'id', clave: 'id', sigla: 'id',
    title: 'name', label: 'name', titulo: 'name', nombre: 'name',
    desc: 'description', details: 'description', descripcion: 'description', notas: 'description',
    objective: 'goal', target: 'goal', final_step: 'goal', objetivo: 'goal', meta: 'goal',
    position: 'order', column: 'order', orden: 'order', posicion: 'order',
    colour: 'color', hue: 'color', matiz: 'color',
    archivada: 'archived', archivado: 'archived',
    canceled: 'cancelled', cancelada: 'cancelled', cancelado: 'cancelled',
    prioridad: 'priority', importance: 'priority', importancia: 'priority', priorite: 'priority', prioridade: 'priority', priorita: 'priority',
    tab: 'tabs', pestana: 'tabs', pestanas: 'tabs', groups: 'tabs', grupos: 'tabs', onglets: 'tabs', abas: 'tabs', schede: 'tabs', categories: 'tabs', categorias: 'tabs',
    tasks: 'steps', items: 'steps', nodes: 'steps', pasos: 'steps', tareas: 'steps', actividades: 'steps',
  },
};

export const TAB_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Tab',
  desc: 'Tab: a group of lines about one topic of life (the main tab, with every line, is implicit and is not listed)',
  required: ['id', 'name'],
  fields: {
    uid: { kind: 'uid', desc: UID_DESC },
    id: { kind: 'id', desc: 'Short key of the tab (UPPERCASE letters, digits and _), used in «tabs:» of the lines' },
    name: str('Name shown on the tab'),
    icon: str('Icon (optional)', { examples: TAB_ICONS.slice(0, 8) }),
    color: COLOR_SPEC,
    order: { kind: 'number', desc: 'Position among the tabs (1 = first after the main tab)', integer: true, min: 0, max: 999 },
  },
  aliases: {
    uuid: 'uid', key: 'id', code: 'id', clave: 'id',
    title: 'name', label: 'name', titulo: 'name', nombre: 'name', nom: 'name', nome: 'name',
    icono: 'icon', icone: 'icon', icona: 'icon', symbol: 'icon', simbolo: 'icon',
    colour: 'color', hue: 'color', couleur: 'color', cor: 'color', colore: 'color',
    position: 'order', orden: 'order', posicion: 'order', ordre: 'order', ordem: 'order', ordine: 'order',
  },
};

const DAY: Spec = {
  kind: 'union',
  desc: 'Day',
  of: [
    str('Day', {
      enum: WEEKDAYS,
      enumAliases: {
        monday: 'mon', tuesday: 'tue', wednesday: 'wed', thursday: 'thu', friday: 'fri', saturday: 'sat', sunday: 'sun',
        lun: 'mon', mar: 'tue', mie: 'wed', jue: 'thu', vie: 'fri', sab: 'sat', dom: 'sun',
        lunes: 'mon', martes: 'tue', miercoles: 'wed', jueves: 'thu', viernes: 'fri', sabado: 'sat', domingo: 'sun',
      },
    }),
    { kind: 'number', desc: '1 = Monday … 7 = Sunday', integer: true, min: 1, max: 7 },
  ],
};

export const PLAN_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Plan',
  desc: 'General data',
  required: ['title'],
  fields: {
    uid: { kind: 'uid', desc: UID_DESC },
    title: str('Title'),
    subtitle: str('Subtitle'),
    start: date('Base date of relative dates («start + 2 w»). Default: the creation date', ['2026-11-04']),
    goal: { kind: 'id', desc: 'Step meaning «plan accomplished» (optional)' },
    workdays: { kind: 'list', desc: 'Working days used to count «business days»', of: DAY },
    holidays: { kind: 'list', desc: 'Holidays (not counted as business days)', of: date('Holiday', ['2026-12-25']) },
    zone: str('IANA time zone of the plan (recurrences without their own zone use it; default UTC)', { examples: ['America/Santiago', 'Europe/Madrid'] }),
  },
  aliases: {
    id: 'uid', uuid: 'uid',
    timezone: 'zone', time_zone: 'zone', zona: 'zone', zona_horaria: 'zone', tz: 'zone',
    name: 'title', titulo: 'title', nombre: 'title',
    description: 'subtitle', subtitulo: 'subtitle', descripcion: 'subtitle',
    start_date: 'start', begin: 'start', begins: 'start', inicio: 'start', fecha_inicio: 'start', comienzo: 'start',
    objective: 'goal', objetivo: 'goal', meta: 'goal',
    business_days: 'workdays', working_days: 'workdays', dias_habiles: 'workdays', dias_laborales: 'workdays',
    vacations: 'holidays', bank_holidays: 'holidays', feriados: 'holidays', festivos: 'holidays',
  },
};

export const TIMELINE_SPEC: ObjectSpec = {
  kind: 'object',
  desc: 'Context date',
  title: 'Context date',
  required: ['date', 'text'],
  fields: {
    date: date('Date (or start of the range)', DATE_EX),
    end: date('End (for ranges)', DATE_EX),
    text: str('Text'),
    kind: str('Kind (default: context)', {
      enum: TIMELINE_KINDS,
      enumAliases: { horizon: 'context', background: 'context', contexto: 'context', task: 'event', appointment: 'event', evento: 'event', due: 'deadline', limit: 'deadline', closing: 'deadline', limite: 'deadline', cierre: 'deadline' },
    }),
    step: { kind: 'id', desc: 'Related step (optional)' },
  },
  aliases: {
    from: 'date', fecha: 'date', desde: 'date', to: 'end', until: 'end', hasta: 'end', fin: 'end',
    label: 'text', title: 'text', name: 'text', texto: 'text', titulo: 'text',
    type: 'kind', tipo: 'kind', node: 'step', task: 'step', paso: 'step',
  },
};

/** A group (box) of steps and sub-groups (REQ_SUBGOAL_MODEL): containment, separate from requirements */
export const GROUP_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Group',
  desc: 'Box that contains steps (their «group») and sub-boxes (their «parent»), at any depth. Belonging to a group is not a requirement; the group is done when everything inside it is',
  required: ['id', 'name'],
  fields: {
    uid: { kind: 'uid', desc: UID_DESC },
    id: { kind: 'id', desc: 'Short key of the group (UPPERCASE letters, digits and _), used in «group» of the steps and «parent» of other groups' },
    name: str('Name of the group'),
    description: str('Description'),
    parent: { kind: 'id', desc: `Key of the group that contains this one (optional; at most ${GROUP_LIMITS.depth} levels; no cycles)` },
    order: { kind: 'number', desc: 'Position among its siblings', integer: true, min: 0, max: GROUP_LIMITS.groups },
  },
  aliases: {
    uuid: 'uid', key: 'id', clave: 'id', title: 'name', titulo: 'name', nombre: 'name', desc: 'description', descripcion: 'description',
    group: 'parent', padre: 'parent', inside: 'parent', dentro_de: 'parent', container: 'parent', caja: 'parent',
    position: 'order', orden: 'order', posicion: 'order',
  },
};

/** Header of one part of a delivery in several files (REQ_YAML_PARTS_FORMAT) */
export const PART_HEADER_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Part header',
  desc: 'Header of one file of a delivery in parts (also allowed in a single file: total 1). Every part is a complete YAML with its own header «part» and its own footer «end» (the LAST key of the file)',
  required: ['plan', 'delivery', 'name', 'index', 'total'],
  fields: {
    plan: { kind: 'uid', desc: 'uid of the plan (the same in every part)' },
    delivery: str('Identifier of this delivery: 16 to 64 letters and digits, the same in every part (a new one for every delivery)'),
    name: str('Base name of the files («plan» for plan.part1.yaml, plan.part2.yaml…)'),
    index: { kind: 'number', desc: 'Number of this part (1 … total); it must match the «.partN» of the file name', integer: true, min: 1, max: FILE_LIMITS.partsMax },
    total: { kind: 'number', desc: `Number of parts of the delivery (1 … ${FILE_LIMITS.partsMax})`, integer: true, min: 1, max: FILE_LIMITS.partsMax },
  },
  aliases: { plan_uid: 'plan', entrega: 'delivery', delivery_id: 'delivery', id: 'delivery', base: 'name', nombre: 'name', number: 'index', part: 'index', parte: 'index', numero: 'index', of: 'total', de: 'total', parts: 'total', partes: 'total' },
};

/** Footer of one part: repeats the delivery, the index and the total, and counts what the part declares */
export const PART_FOOTER_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Part footer',
  desc: 'Footer of a part: the LAST key of the file. It repeats delivery, index and total, and counts the step entries and lines written in this part (a truncated file is detected)',
  required: ['delivery', 'index', 'total', 'steps'],
  fields: {
    delivery: str('Same as part.delivery'),
    index: { kind: 'number', desc: 'Same as part.index', integer: true, min: 1, max: FILE_LIMITS.partsMax },
    total: { kind: 'number', desc: 'Same as part.total', integer: true, min: 1, max: FILE_LIMITS.partsMax },
    steps: { kind: 'number', desc: 'Number of step entries written in this part (under every «steps»)', integer: true, min: 0, max: FILE_LIMITS.nodesPerFile },
    lines: { kind: 'number', desc: 'Number of line entries written in this part (optional)', integer: true, min: 0, max: PLAN_LIMITS.lines },
  },
  aliases: { entrega: 'delivery', delivery_id: 'delivery', number: 'index', part: 'index', parte: 'index', of: 'total', parts: 'total', pasos: 'steps', step_count: 'steps', lineas: 'lines', line_count: 'lines' },
};

/** An explicit deletion of an update (REQ_UPDATE_NO_DELETE): by uid, never by absence */
export const DELETE_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Deletion',
  desc: 'An element to delete in an update, named by its uid (unambiguous). Deleting a line deletes its steps; deleting a group moves its content to the parent group',
  required: ['uid', 'kind'],
  fields: {
    uid: { kind: 'uid', desc: 'uid of the element to delete' },
    kind: str('Kind of element', { enum: DELETE_KINDS, enumAliases: { paso: 'step', tarea: 'step', node: 'step', linea: 'line', lane: 'line', grupo: 'group', box: 'group', caja: 'group', pestana: 'tab' } }),
    id: { kind: 'id', desc: 'Its key (optional, only to make the file readable; the uid decides)' },
  },
  aliases: { uuid: 'uid', type: 'kind', tipo: 'kind', clase: 'kind', key: 'id', clave: 'id' },
};

export const ROOT_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Plan file',
  desc: `Plan file (format ${FORMAT_VERSION})`,
  required: ['format', 'plan', 'lines'],
  fields: {
    format: { kind: 'string', desc: `Version of the file format (${FORMAT_VERSION}, the version of the application)`, enum: [FORMAT_VERSION], examples: [FORMAT_VERSION], fixed: true },
    part: PART_HEADER_SPEC,
    mode: str('full (default: the file is the whole plan: create or replace) or update (only what the file names is created or changed; what is absent is kept)', { enum: UPLOAD_MODES, enumAliases: { complete: 'full', whole: 'full', replace: 'full', completo: 'full', lines: 'update', partial: 'update', merge: 'update', parcial: 'update', modify: 'update', modificar: 'update', actualizar: 'update', edit: 'update' } }),
    delete: { kind: 'list', desc: 'Only with «mode: update»: elements to delete, each by its uid (absence never deletes)', of: DELETE_SPEC },
    plan: PLAN_SPEC,
    tabs: { kind: 'list', desc: 'Tabs that group lines by topic (optional)', of: TAB_SPEC },
    groups: { kind: 'list', desc: 'Groups (boxes) of steps and sub-groups (optional)', of: GROUP_SPEC },
    timeline: { kind: 'list', desc: 'Context dates that are not steps (holidays, other people’s trips, closings…)', of: TIMELINE_SPEC },
    lines: { kind: 'list', desc: 'Lines of steps (order does not matter)', of: LINE_SPEC },
    private: PRIVATE_SPEC,
    end: PART_FOOTER_SPEC,
  },
  aliases: {
    version: 'format', formato: 'format',
    modo: 'mode', upload_mode: 'mode',
    remove_lines: 'delete', delete_lines: 'delete', remove: 'delete', deletions: 'delete', eliminar: 'delete', borrar: 'delete', quitar_lineas: 'delete', eliminar_lineas: 'delete',
    header: 'part', parte: 'part', encabezado: 'part', footer: 'end', pie: 'end', fin: 'end', cierre: 'end',
    boxes: 'groups', cajas: 'groups', grupos_de_pasos: 'groups', subobjectives: 'groups',
    privado: 'private', owner: 'private', owner_data: 'private',
    general: 'plan', project: 'plan', datos: 'plan', proyecto: 'plan',
    tab: 'tabs', pestana: 'tabs', pestanas: 'tabs', onglets: 'tabs', abas: 'tabs', schede: 'tabs', grupos: 'groups',
    calendar: 'timeline', agenda: 'timeline', dates: 'timeline', cronograma: 'timeline', calendario: 'timeline', fechas: 'timeline',
    lanes: 'lines', tracks: 'lines', areas: 'lines', lineas: 'lines', linea: 'lines', macrotareas: 'lines',
  },
};

/** Root keys that actually belong to «plan» (moved there) */
export const ROOT_PLAN_KEYS = ['title', 'subtitle', 'start', 'goal', 'workdays', 'holidays', 'uid', 'zone'] as const;

/** Free keys allowed anywhere (YAML anchors and personal notes) */
export function isFreeKey(key: string): boolean {
  return key.startsWith('x-') || key.startsWith('_');
}

