# Core contract of Action Plan v0.8.1 (`@plan/core`, `@plan/config`)

What the server, Word, offline, diagram, views and editor areas use from the core after the merge of
`area/core`. Everything here is pure TypeScript (browser and server), exported from `@plan/core`
(engine, calendar, recurrence, quantities), `@plan/core/file` (format, parts, limits, private
sections) and `@plan/core/edit` (edit operations); limits and enums come from `@plan/config`
(`shared/config/src/format.ts`). The format itself is documented in `src/data/README.md` (its field
reference is generated from the specification) and `src/data/schema/tasks.schema.json`.

**Rule for every area:** never re-implement a rule below. If a view needs a category, a highlight,
a priority, an explanation or a calendar entry, call the function; that is what keeps the diagram,
the board, the calendar, the lists, the Word and the API consistent.

---

## 1. Configuration (`@plan/config`)

| Constant | Value | Use |
|---|---|---|
| `FORMAT_VERSION` | `8` | The only format |
| `FILE_LIMITS.nodesPerFile` | `16_384` | Admission limit per file **and per part** (declared step entries + groups) |
| `FILE_LIMITS.planNodes` | `1_048_576` | Combined plan (steps incl. `repeat` instances and series milestones, + groups); default of `maxSteps` |
| `FILE_LIMITS.yamlBytes` | `67_108_864` | YAML bytes per delivery (sum of the parts, UTF-8) |
| `FILE_LIMITS.partsMax` | `256` | Files per delivery (`YAML_PARTS.max` is the same) |
| `ASSISTANT_NODES_PER_FILE` | `10_000` | Editorial limit the **Word** tells the assistant (`YAML_PARTS.splitAt` is now this alias; the previous version's 6144 is gone) |
| `DELIVERY_ID_PATTERN` | `/^[A-Za-z0-9]{16,64}$/` | `part.delivery` |
| `PRIORITY_LEVELS`, `DEFAULT_PRIORITY` | `very_high, high, normal, low`; `normal` | Lines and steps (`LINE_PRIORITIES`/`LinePriority` are aliases) |
| `PRIORITY_HIGHLIGHT_HOURS` | `168 / 48 / 24 / 6` | Highlight windows |
| `PROGRESS_STATUSES` | `pending, doing, done, cancelled, failed` | Persisted progress |
| `EVENT_CATEGORIES` | `done, failed, cancelled, off_route, time_conflict, doing, waiting, todo` | Classification (precedence = this order) |
| `BLOCKED_LONG_MS` | 72 h | «Blocked for more than three days» |
| `DECISION_SELECTIONS`, `BLOCK_ACTIVATIONS` | `single, multiple`; `doing, window` | |
| `GROUP_LIMITS`, `RETRY_LIMITS`, `RECURRENCE_LIMITS`, `QUANTITY_LIMITS`, `MONEY_LIMITS`, `PRIVATE_LIMITS` | see format.ts | |

i18n: `m.areas.core` has `categories`, `states`, `causes`, `resolutions`, `rules`, `decideFor({ title })`
and `detach.{retry,blocks}` in the five locales; `m.priority.names` now has the four v0.8.1 levels;
`m.issues` and `m.intents` have every new code (§9).

## 2. Loading a delivery (server + upload UI)

```ts
import { loadDelivery, orderParts, normalizeYamlFileName, checkYamlByteLimit } from '@plan/core/file';

// Browser, before sending: names (AP2_YAML_TXT) and bytes (AP2_LIMITE_YAML) with File.size
const names = orderParts(files);                 // {ok:false, problem:{code:'upload-extension'|'upload-name-collision'|'upload-names'|'upload-parts'}}
const bytes = checkYamlByteLimit(files.map((f) => ({ name: f.name, sizeBytes: f.size })));   // exactly the limit passes

// Server, after receiving (measure the raw bytes before decoding too: the server is the authority)
const r = loadDelivery(parts /* {name, text}[] */, currentDocOrNull, { now, previous, states, maxSteps });
r.ok; r.issues;              // Issue[] with file, line, col (single file: no file)
r.files;                     // normalized names, in the order of the parts (x.yaml.txt → x.yaml)
r.delivery;                  // { plan, delivery, name, total } | null
r.bytes;                     // UTF-8 bytes of the delivery
r.mode;                      // 'full' | 'update'
r.update;                    // UpdateReport | null: created, changed, moved, deleted (with consequences)
r.privateSections;           // PrivateSections | null (owner-only, never in r.document)
```

`loadPlanParts` and `loadPlanUpload`/`loadPlanText` are thin wrappers of `loadDelivery`. Pipeline:
bytes → each file read → part envelopes (header `part`, footer `end` as the **last key**, counts,
same plan/delivery/name/total, file name = header, every index once, format 8 in every part) →
16,384 declared nodes per file → join by uid → `mode: update` merge → plan validation (combined node
limit before building) → private sections.

**Update mode (AP2_ACTUALIZAR_SIN_BORRAR):** `mergeUpdate` matches by uid then key, merges **field by
field**, never deletes by absence, applies the explicit `delete: [{ uid, kind, id? }]` (kinds `step |
line | group | tab`) and reports each deletion with its cascade (`steps` of a line, `moved` content of
a group, `detached` references). **Server:** require a specific confirmation when
`r.update.deleted.length > 0` before applying (the preview must list them).

**Exporter:** `renderYaml(doc, { states, tabs, lineTabs, privateSections? })` writes every v0.8.1 field and
progress; `privateSections` only for the owner's full private export. Splitting for assistants or
downloads in parts: `splitPlanIntoParts(doc, { name, delivery, maxNodesPerPart })` +
`renderYamlPart(part)` (whole steps; a line continues by uid; joined back = same plan). A single
download of any admitted size is simply `renderYaml` (no parts).

Issue codes the upload UI must show (all localized): `yaml-bytes-exceeded`, `file-nodes-exceeded`,
`plan-nodes-exceeded`, `part-header-missing`, `part-header-invalid`, `part-footer-missing`,
`part-footer-mismatch`, `part-foreign`, `part-missing`, `part-repeated`, `part-name-mismatch`,
`part-version-mixed`, `part-count-mismatch`, `delete-unknown`, `delete-kept`, `delete-mode`. API error
codes: `upload-name-collision` (new) besides `upload-extension | upload-names | upload-parts`.

Helpers: `countDeclaredNodes(doc)`, `countPlanNodes(doc)`, `checkFileNodeLimit`, `checkPlanNodeLimit`
(one central counter), `measureUtf8Bytes(text)`, `normalizeYamlFileNames(names)`,
`findYamlNameCollisions(names)`.

## 3. The model of format 8 (types in `model.ts`)

`TaskDef`/`PlanNode` gained (optional): `priority`, `group`, `selection`, `quantity`, `money`,
`recurrence` (`RecurrenceRule`), `goal` (`CountGoalRule`), `retry` (`RetryRule`), `blocks`
(`BlockRule`), `exclusive`. `CompiledPlan` gained `zone`, `groups` (by key), `exclusives` (key →
members). `ReqAtom` gained `min` (`ID>=60%`, `ID>=40`) and `measure` (`ID.available`).

`NodeRecord` (progress, by step uid in the database) gained, all optional:
`phase: 'doing' | 'cancelled' | 'failed' | null`, `startedAt`, `phaseAt`, `chosen[]`, `discarded[]`,
`closed`, `contributions[]`, `money[]`, `occurrences{key → {status, at}}`, `attempts[]`, `exception
{rules[], at, reason}`. `NodePatch` mirrors them. **Server integration point:** `node_state` stores only
the basic columns today; persist the new fields (e.g. one JSON column `progress_json`) and map them in
`upsertState`/`states()`. Use `applyDeclaredState(prev, declared, now)` for the progress declared by a
file (`applyDeclared` in `services/plans.ts` still ignores the v0.8.1 fields).

## 4. Evaluation (`evaluatePlan`) — new fields of `NodeEval`

`progress` (persisted: pending/doing/done/cancelled/failed; the availability stays in `status`),
`doing`, `startedAt`, `cancelledBy: 'user'|'line'|null`, `priority`, `priorityInherited`,
`quantity` (`QuantityEvaluation`), `money` (`MoneyEvaluation`), `series` (`{ summary, goal, ended }`),
`retry` (`{ attempt, failures, max, exhausted }`), `blockedBy` (active blocking events),
`exclusive` (`{ group, occupant, conflict }`), `exception` (confirmed rules). New `excludedBy:
'discard'`, new `failedBy: 'forced' | 'attempts' | 'goal'`, new `blockReason` kinds
`{kind:'event', sources, until, reason}` and `{kind:'exclusive', group, occupant, conflict}`.
`Evaluation.decisions[id] = { selection, chosen, discarded, pending, closed }`,
`Evaluation.exclusives[group]`, `OptionEval.discarded`.

## 5. Shared predicates every view must use

```ts
import { classifyNode, classifyOccurrence, isBlockedBeyond, isEventHighlighted, isStepHighlighted, resolveEffectivePriority } from '@plan/core';

classifyNode(plan, ev, id);          // EventCategory | null (notes and START: null)
classifyOccurrence(plan, ev, id, ev.nodes[id].record.occurrences?.[key]);
isBlockedBeyond(plan, ev, id);       // Steps panel: leave it out of the actions while true
isStepHighlighted(ne, now);          // diagram / board / lists
isEventHighlighted({ start, end, priority: ne.priority, terminal }, now);   // calendar events
resolveEffectivePriority(plan, id);  // { priority, inherited } (also ne.priority)
```

**Classification precedence** (exactly one): `done` → `failed` → `cancelled` (by the person, by its
line, or depending only on cancelled steps) → `off_route` (branch not taken, discarded option,
pruned) → `time_conflict` (impossible dates, or XOR conflict) → `doing` → `waiting` (requirements
pending, any block, «not before» not arrived, a wait not completed) → `todo` (available).
**Highlight:** pending events from `PRIORITY_HIGHLIGHT_HOURS[priority]` before the effective start,
inclusive at the exact start of the window, until their end; never terminal ones.
**Blocked > 3 days:** `estimateEarliestAvailability` (a lower bound from «not before», known block
ends, timers and requirements: AND = latest, OR = earliest, unknown = now) is more than 72 h away.

## 6. Progress intents and forced transitions

`planIntent(plan, ev, intent)` → `{ ops, msg, rejected? }`, then `applyOps(state, ops, nowIso)`. New
intents (validated from the network by `validateIntent`): `start`, `pause`, `cancel`, `uncancel`,
`fail`, `choose-many {options, close?}`, `discard {option}`, `restore {option}`, `contribute
{contribution}`, `uncontribute {id}`, `money {entry}`, `unmoney {id}`, `occurrence {key?, status, at?}`
(without key: today's occurrence in the series zone, else the next one), `attempt-failed`. `check` on a
recurring step marks today's occurrence; on a quantity/money step it is refused (they complete with
their amounts).

Forced states (AP2_FORZAR_ESTADO), cancellation preview (AP2_CANCELAR_NODO), timers (AP2_TIMERS_*):

```ts
import { previewTransition, validateTransitionCommit, previewTimerAction, computeTimerDue, listDueTimers, planTimerCompletion } from '@plan/core';

const p = previewTransition(plan, state, now, { nodeId, to: 'done', reason });
// p.allowed, p.normal, p.brokenRules, p.exceptionsNeeded (confirmable), p.forbidden (never forced:
// requirements, excluded, line-cancelled, exclusive), p.explanation (BlockExplanation for upstream
// impediments), p.effects { nowAvailable, nowWaiting, nowExcluded, nowFailed, stillOpen, datesChanged },
// p.ops, p.digest
// UI: show rules + effects, ask to confirm p.exceptionsNeeded, send { nodeId, to, confirmed, digest, reason }
const c = validateTransitionCommit(plan, stateAtCurrentRevision, now, { nodeId, to, confirmed, digest, reason });
// c.ok → apply c.ops (the record keeps exception {rules, at, reason}); else c.code:
//   'needs-reconfirm' (the situation changed: show c.preview again) | 'forbidden' | 'not-allowed'
```

**Server:** run `validateTransitionCommit` inside the write transaction with the revision you hold;
persist the audit (actor, rules, reason, effective instant, resulting state). Timers: `listDueTimers(plan,
ev, from, to)` gives `{ nodeId, uid, dueAt, source, jobKey }` (`jobKey = <uid>:<iteration>`: claim it
with a unique key so only one replica applies it), `planTimerCompletion(plan, ev, id)` the idempotent op
(null when not due, cancelled or already recorded). `previewTimerAction(..., 'complete-early' | 'cancel'
| 'undo')`: early completion needs the `timer-early` exception; a cancelled timer keeps its result.
Allowed states per kind: `ALLOWED_STATES`, `isStateAllowed(kind, status)`.

## 7. Diagnosis (AP2_ANALIZAR_REQUISITOS, AP2_EXPLICAR_BLOQUEOS)

```ts
const a = analyzeRequirements(plan, ev, id);  // { actionable, own: Cause[], causes: Cause[], alternatives: Alternative[], cycles }
const x = explainBlock(plan, ev, id);          // { rule, analysis, stages: ActionStage[], openAlternatives, impossible }
// Cause: { node, uid, kind: CauseKind, chain (target first), until, resolutions: ResolutionKind[], params }
// ActionStage: { index, steps: [{ node, uid, action, alternatives, reason, until }], waits } — same stage = parallel
```

Spec example A ← B ← {C, D (deadline passed)}: causes `D overdue [reschedule, confirm-exception]`
and `C pending [complete]`; stages `[C:complete ‖ D:reschedule|confirm-exception] → [B:complete] →
[A:complete]`. Labels: `m.areas.core.causes[kind]`, `m.areas.core.resolutions[kind]`, `m.areas.core.rules[rule]`.

## 8. Decisions, quantities, money, recurrences, groups, blocking

- Decisions: `ev.decisions[id]` (`chosen`, `discarded`, `pending`, `closed`); options are evaluated by
  membership; discarding never closes; single + several chosen = none counts until resolved (issue
  `decision-selection-incompatible` when importing).
- Quantities/money: `evaluateQuantity`, `meetsQuantityThreshold`, `evaluateMoney`, `parseMoneyAmount`,
  `formatMoney`, `convertMoney` (half-even), `reserveFunds`/`releaseReservation` (pure; the server adds
  the atomic DB reservation), `getCurrencyMinorDigits`.
- Recurrences: `expandOccurrences(rule, from, to)` ([from, to) on the effective start, exceptions applied
  first), `resolveOccurrence`, `buildOccurrenceKey(uid, key)` (`uid@key` for reminders: AP2_REC_NOTIFICAR),
  `recordOccurrenceResult`, `countSuccessesByLocalDay`, `evaluateCountGoal`, `listGoalPeriods`,
  `evaluateGoalPeriod`, `closeGoalPeriod` (persist the period result when it closes), zone helpers
  (`convertLocalToInstant`, `convertInstantToLocal`, `getLocalDateKey`, `isValidTimeZone`).
- Groups: `evaluateGroups(plan, ev)`, `listGroupChildren`, `listGroupSteps`, `canMoveGroup`,
  `previewGroupDelete`, `validateGroupTree`.
- Blocking/XOR (computed, never stored): `ev.nodes[id].blockReason/blockedBy/exclusive`,
  `ev.exclusives`, `describeControllerActivity`, `listBlockTargets`, `getStepWindow`. **Server:** enforce
  «one occupant per XOR group» atomically when a member enters doing (e.g. a unique row per group).

## 9. Calendar data (no UI)

```ts
const entries = [...buildTimeline(plan, ev), ...buildOccurrenceEntries(plan, ev, from, to)];  // occurrences: entry.occurrence = key
const real = buildRealSummary(plan, ev, entries);
// real.entries (confirmed pending work on the current route, incl. chosen alternatives)
// real.decisions (dated «Decide for E»: date = the decision's own date) / real.undated (pending actions without a time)
// real.commitment[id] = { level: 'confirmed'|'possible'|'out', awaits: decision | null }
```

Synthetic keys: `decide:<decision uid>:<destination uid>`; label with `m.areas.core.decideFor({ title })`.
`eventGroup` (calendar filters) now counts a step in doing as `active`.

## 10. Edit operations (`@plan/core/edit`, AP2_EDITOR_BASE)

One pipeline for both editors: `checkEditOps(input)` → `planEdit(doc, ops, { now, previous, maxSteps })`
(applies, then validates with the same loader as an upload). `step.update { set }` accepts every v0.8.1 step
field (`priority` (null = inherit), `group`, `selection`, `quantity`, `money`, `recurrence`, `retry`,
`blocks`, `exclusive`, …). New ops: `group.create { uid?, group }`, `group.update { uid, set }` (a new
`parent` moves it; containment cycles refused), `group.reorder { parent, order }`, `group.delete { uid }`
(content moves to the parent). Progress changes are intents (§6), never edit ops. `detachKey` now also
removes references in `retry` and `blocks` (`DetachChange.what: 'retry' | 'blocks'`).

## 11. Private sections of a full export (server)

```ts
import { readPrivateSections, renderPrivateSections, mergePrivateSections, describeShareStatus } from '@plan/core/file';
const { sections, report } = mergePrivateSections(current, r.privateSections, { now, userUid, knownOwnerUids });
// report.added / updated / unchanged / rejected[{kind, id, code}]; revoked or expired links never reactivate
renderYaml(doc, { ..., privateSections: sections });   // only for the owner's private full export
```

## 12. Scale (AP2_ESCALA_DATOS)

`buildPlanIndex(plan)` (uid → node, key ↔ uid, incoming/outgoing adjacency, one pass),
`updateIndexEdges`, `renameIndexKey`, `addIndexNode`, `removeIndexNode`, `listAffected(index, ids)`
(what to re-evaluate after a small edit), `buildIdentityIndex(def)` (key → uid per kind, uid → kind).
Measured on a 16,384-node file: read ≈ 0.35 s, validate ≈ 0.5 s, evaluate ≈ 0.1 s, index ≈ 0.01 s.
