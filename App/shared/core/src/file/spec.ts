import { COLOR_ALIASES, FORMAT_VERSION, LINE_PRIORITIES, NAMED_COLORS, PLAN_LIMITS, TAB_ICONS, YAML_PARTS } from '@plan/config';
import { STATE_EXCEPTION_RULES } from '../model.ts';

/**
 * Specification of tasks.yaml (format 8). One source for the reader and the JSON Schema.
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
  | { kind: 'string'; desc: string; enum?: readonly string[]; enumAliases?: Readonly<Record<string, string>>; examples?: readonly string[]; pattern?: string }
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
export const UPLOAD_MODES = ['full', 'lines'] as const;
export { LINE_PRIORITIES };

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

const STATE_SPEC: Spec = {
      kind: 'union',
      desc: 'Declared state: applied to the database whenever this declaration changes',
      of: [
        str('done or pending (also true/false; for decisions: the chosen option)', { examples: ['done', 'pending'] }),
        {
          kind: 'object',
          desc: 'Detailed state',
          fields: {
            started_at: date('Instant when the step started'),
            phase: str('Explicit progress phase of an unfinished step', { enum: ['doing', 'cancelled', 'failed'] }),
            exceptions: { kind: 'object', desc: 'Exact rule scopes preserved by an exported correction', fields: Object.fromEntries(STATE_EXCEPTION_RULES.map((rule) => [rule, str('Previously approved scope')])) },
            timer_paused: bool('An expired timer was reopened manually and is awaiting resumption'),
            done: bool('Checked'),
            at: date('When it was done (for dates depending on «STEP.done»)', ['2026-11-03', '2026-11-03 10:00']),
            choice: { kind: 'union', desc: 'Chosen option (decisions); null to reopen', of: [str('Option'), { kind: 'any', desc: 'null' }] },
            decision: {
              kind: 'object', desc: 'Explicit decision state. Each label appears only once across both lists. An empty confirmed list leaves the decision open.',
              required: ['confirmed', 'discarded'],
              fields: {
                confirmed: { kind: 'list', desc: 'Confirmed labels (at most one with decision_mode: one)', of: str('Option label') },
                discarded: { kind: 'list', desc: 'Explicitly discarded labels', of: str('Option label') },
              },
            },
            value: { kind: 'union', desc: 'Entered value (input); null to clear', of: [str('Value'), { kind: 'any', desc: 'null' }] },
          },
          aliases: {
            completed: 'done', checked: 'done', hecho: 'done', completado: 'done',
            when: 'at', date: 'at', done_at: 'at', fecha: 'at', cuando: 'at',
            option: 'choice', chosen: 'choice', eleccion: 'choice', opcion: 'choice',
            entered: 'value', valor: 'value', dato: 'value',
          },
        },
      ],
    };

export const STEP_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Step',
  desc: 'A step of a line',
  required: ['id', 'title'],
  fields: {
    quantity: {
      kind: 'object', desc: 'Progress measured in exact nonnegative decimal quantities.',
      required: ['unit', 'target', 'collected'],
      fields: { unit: str('Unit of measure'), target: str('Positive decimal string'), collected: str('Quantity already collected as a decimal string') },
    },
    funds: {
      kind: 'object', desc: 'A funding source, with mutually exclusive free, reserved and paid amounts.',
      required: ['currency', 'total'],
      fields: { currency: str('Three-letter currency code'), total: str('Total funding in a decimal string'),
        reserved: str('Reserved amount in the same currency'), paid: str('Confirmed payments in the same currency') },
    },
    amounts: {
      kind: 'object', desc: 'Quantitative conditions in addition to the regular requirements.',
      required: ['mode', 'items'],
      fields: {
        mode: str('All conditions or any condition', { enum: ['all', 'any'] }),
        items: { kind: 'list', desc: 'Quantitative conditions', of: {
          kind: 'object', desc: 'One threshold', required: ['source', 'metric', 'unit', 'minimum'],
          fields: {
            source: { kind: 'uid', desc: 'Stable UID of the step that provides the amount' },
            metric: str('Amount to compare', { enum: ['collected', 'free', 'reserved', 'paid'] }),
            unit: str('Matching unit or currency code'),
            minimum: str('Positive minimum as a decimal string'),
          },
        } },
      },
    },
    gate: {
      kind: 'object', desc: 'Directed event blocker or mutual-exclusion group. Scheduled windows are [from, to).',
      required: ['mode'],
      fields: {
        mode: str('Activation by progress (doing) or a confirmed schedule (scheduled)', { enum: ['doing', 'scheduled'] }),
        targets: { kind: 'list', desc: 'Stable UIDs of affected nodes or lines', of: { kind: 'uid', desc: 'Target UID' } },
        exclusive: str('Stable resource key shared by mutually exclusive events'),
        reason: str('Why the event blocks these actions'),
      },
    },
    priority: str('Priority of the step; inherits the line when absent', { enum: LINE_PRIORITIES }),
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
    group: {
      kind: 'object', desc: 'Containment independent of requires. A container is an automatic milestone that completes after its active members.',
      fields: {
        container: bool('Makes this milestone a group container'),
        parent: { kind: 'uid', desc: 'UID of the parent group in the same line' },
        order: { kind: 'number', integer: true, min: 0, max: PLAN_LIMITS.steps, desc: 'Sibling position. Unspecified positions follow the ordered entries.' },
      },
    },
    decision_mode: str('Decisions only: confirm one or several options. Defaults to one.', { enum: ['one', 'many'] }),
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
    auto_complete: date('A checkable step completes automatically at this time once its requirements hold', DATE_EX),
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
            successes: { kind: 'number', desc: 'Required successes among these opportunities; defaults to all', integer: true },
            closes: date('Optional close of the opportunity period', DATE_EX),
            occurrences: { kind: 'list', desc: 'Overrides keyed by the original ordinal. Moving a date retains the occurrence UID.', of: {
              kind: 'object', desc: 'An individual occurrence', required: ['n'], fields: {
                n: { kind: 'number', desc: 'Original ordinal', integer: true },
                date: { kind: 'union', desc: 'New date or range', of: [date('Scheduled date', DATE_EX), RANGE] },
                state: STATE_SPEC,
              },
            } },
            timezone: str('IANA time zone of this series, e.g. America/Santiago', { examples: ['America/Santiago'] }),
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
    restarts: { kind: 'id', desc: 'Loop: completing this step restarts the given earlier step and the path between them. Use the current step key for explicit retries with normal completion as the exit.' },
    annotates: { kind: 'id', desc: 'Notes only: the step this note accompanies' },
    blocked: { kind: 'union', desc: 'Manual block: true or the reason', of: [bool('Blocked'), str('Reason of the block')] },
    blocked_if: { kind: 'req', desc: 'Conditional block: blocked while the expression holds. Accepts «not»: "A and not B" blocks from when A is done until B is' },
    address: str('Physical address (offered to open in a map)'),
    links: { kind: 'list', desc: 'Links of the step', of: LINK },
    contacts: { kind: 'list', desc: 'E-mails, phones or other contacts', of: str('Contact') },
    checklist: { kind: 'list', desc: `Optional checklist (APP_CHECKLIST): items to tick before the step can be completed, with sub-items up to ${PLAN_LIMITS.checklistDepth} levels`, of: checklistItem(PLAN_LIMITS.checklistDepth) },
    state: STATE_SPEC,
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
    series: 'repeat', recurrence: 'repeat', repeats: 'repeat', repetir: 'repeat', serie: 'repeat',
    restart: 'restarts', loop_to: 'restarts', back_to: 'restarts', reinicia: 'restarts', vuelve_a: 'restarts',
    annotate: 'annotates', note_for: 'annotates', anota: 'annotates',
    block: 'blocked', bloqueado: 'blocked', bloqueo: 'blocked',
    block_if: 'blocked_if', blocked_while: 'blocked_if', bloqueado_si: 'blocked_if', bloqueado_mientras: 'blocked_if',
    location: 'address', place: 'address', direccion: 'address', lugar: 'address', ubicacion: 'address',
    urls: 'links', link: 'links', enlaces: 'links', enlace: 'links',
    contact: 'contacts', phone: 'contacts', email: 'contacts', contactos: 'contacts', telefono: 'contacts', correo: 'contacts',
    check_list: 'checklist', checklists: 'checklist', todo: 'checklist', to_do: 'checklist', subtasks: 'checklist', lista: 'checklist', lista_de_verificacion: 'checklist', pendientes: 'checklist',
    status: 'state', estado: 'state',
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
    priority: str('Priority of the line (default: normal)', {
      enum: LINE_PRIORITIES,
      enumAliases: {
        alta: 'high', prioritaria: 'high', prioritario: 'high', prioridad: 'high', urgente: 'high', urgent: 'high', critical: 'high', critica: 'high', top: 'high', important: 'high', importante: 'high',
        media: 'normal', medium: 'normal', default: 'normal', regular: 'normal', moyenne: 'normal',
        secundaria: 'secondary', secundario: 'secondary', baja: 'secondary', low: 'secondary', minor: 'secondary', secondaire: 'secondary', secondaria: 'secondary',
        opcional: 'optional', opcion: 'optional', facultativa: 'optional', facultativo: 'optional', nice_to_have: 'optional', optionnel: 'optional', opzionale: 'optional',
      },
    }),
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
    timezone: str('IANA time zone for local times, business days and automatic completion', { examples: ['America/Santiago'] }),
    workdays: { kind: 'list', desc: 'Working days used to count «business days»', of: DAY },
    holidays: { kind: 'list', desc: 'Holidays (not counted as business days)', of: date('Holiday', ['2026-12-25']) },
  },
  aliases: {
    id: 'uid', uuid: 'uid',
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

export const PART_DELIVERY_PATTERN = '^[A-Za-z0-9_-]{16,64}$';

export const PART_SPEC: ObjectSpec = {
  kind: 'object',
  desc: 'Envelope of a numbered YAML part. The part header and end_part footer must be identical.',
  required: ['format', 'plan_uid', 'delivery', 'base', 'index', 'total', 'declarations'],
  fields: {
    format: { kind: 'number', desc: 'Version of the part', integer: true, min: FORMAT_VERSION, max: FORMAT_VERSION },
    plan_uid: { kind: 'uid', desc: 'UID of the plan in this delivery' },
    delivery: { kind: 'string', desc: 'Opaque delivery identifier, shared only by parts of this delivery', pattern: PART_DELIVERY_PATTERN },
    base: str('File name without the .partN.yaml or .partN.yml suffix'),
    index: { kind: 'number', desc: 'One-based part index', integer: true, min: 1, max: YAML_PARTS.max },
    total: { kind: 'number', desc: 'Number of parts in this delivery', integer: true, min: 1, max: YAML_PARTS.max },
    declarations: { kind: 'number', desc: 'Number of entries under lines[].steps in this part, before expansion', integer: true, min: 0, max: YAML_PARTS.declarationsPerFile },
  },
};

export const ROOT_SPEC: ObjectSpec = {
  kind: 'object',
  title: 'Plan file',
  desc: `Plan file (format ${FORMAT_VERSION})`,
  required: ['format', 'plan', 'lines'],
  fields: {
    private_backup: { kind: 'any', desc: 'Signed private export metadata. Only the originating account can restore it.' },
    format: { kind: 'number', desc: `Version of the file format (${FORMAT_VERSION})`, integer: true, min: FORMAT_VERSION, max: FORMAT_VERSION },
    part: PART_SPEC,
    mode: str('Upload mode: full (the file describes the whole plan) or lines (updates supplied lines and steps and retains omitted elements)', { enum: UPLOAD_MODES, enumAliases: { complete: 'full', whole: 'full', partial: 'lines', merge: 'lines', parcial: 'lines', lineas: 'lines' } }),
    remove_lines: { kind: 'idList', desc: 'Only with «mode: lines»: keys or UIDs of the whole lines to delete after confirmation' },
    plan: PLAN_SPEC,
    tabs: { kind: 'list', desc: 'Tabs that group lines by topic (optional)', of: TAB_SPEC },
    timeline: { kind: 'list', desc: 'Context dates that are not steps (holidays, other people’s trips, closings…)', of: TIMELINE_SPEC },
    lines: { kind: 'list', desc: 'Lines of steps (order does not matter)', of: LINE_SPEC },
    end_part: PART_SPEC,
  },
  aliases: {
    version: 'format', formato: 'format',
    modo: 'mode', upload_mode: 'mode',
    delete_lines: 'remove_lines', quitar_lineas: 'remove_lines', eliminar_lineas: 'remove_lines',
    general: 'plan', project: 'plan', datos: 'plan', proyecto: 'plan',
    tab: 'tabs', pestana: 'tabs', pestanas: 'tabs', groups: 'tabs', grupos: 'tabs', onglets: 'tabs', abas: 'tabs', schede: 'tabs',
    calendar: 'timeline', agenda: 'timeline', dates: 'timeline', cronograma: 'timeline', calendario: 'timeline', fechas: 'timeline',
    lanes: 'lines', tracks: 'lines', areas: 'lines', lineas: 'lines', linea: 'lines', macrotareas: 'lines',
  },
};

/** Root keys that actually belong to «plan» (moved there) */
export const ROOT_PLAN_KEYS = ['title', 'subtitle', 'start', 'goal', 'workdays', 'holidays', 'uid'] as const;

/** Free keys allowed anywhere (YAML anchors and personal notes) */
export function isFreeKey(key: string): boolean {
  return key.startsWith('x-') || key.startsWith('_');
}

/** Named colors (and their aliases in other languages) accepted in «color:» */
export const COLOR_NAMES: readonly string[] = [...Object.keys(NAMED_COLORS), ...Object.keys(COLOR_ALIASES)];
