# Report · area core (branch `area/core`)

Scope: `src/shared/core/**`, `src/shared/config/src/{format,plan}.ts`, `src/data/**`, the this version core
messages, and the minimal adaptations of `src/backend` and `src/app` needed to compile and keep the
tests green. The contract for the other areas is `docs/design/contracts/core.md`.

**State at the end:** `npm run typecheck` clean (0 errors in config, i18n, core, backend, app);
`npm test` green: core 345 tests (baseline 166), i18n 24, backend 148, app 78. No new
dependency (`yaml` and the dev tools were already there). No Docker run.

## Steps

| Step | State | What was done / why not |
|---|---|---|
| REQ_SCHEMA_VERSION | Done | `format: <version>` is the one contract of parser, renderer, JSON Schema, examples, parts (each part checked) and messages; another version is rejected naming the expected one. Export → import keeps uids, keys, this version fields and progress (tests). |
| REQ_UID_DB (core side) | Done | `^[A-Za-z0-9]{64}$`, unique across plan, tabs, groups, lines and steps (one set in the builder; duplicates replaced and reported); `buildIdentityIndex` (key → uid per kind, uid → kind); renames and moves keep the uid (edit ops, update mode). DB constraints are the server engineer's. |
| REQ_LIMIT_NODES | Done | One central counter (`file/limits.ts`): 16,384 declared nodes per file and per part (inclusive), 1,048,576 effective nodes per plan (repeat instances + series milestone + groups) counted from the file before building; the exceeding file is named. Tests at 16,384/16,385 and 1,048,576/1,048,577. |
| REQ_LIMIT_YAML | Done (core) | 67,108,864 bytes per delivery, UTF-8 measured without encoding (`measureUtf8Bytes`, `checkYamlByteLimit` for `File.size`), checked before parsing; multibyte tests. The server must also measure raw bytes before decoding (integration). |
| REQ_YAML_TXT | Done | `normalizeYamlFileName`: `.yaml/.yml` any case, `x.yaml.txt → x.yaml` (only the last `.txt`), other `.txt` refused, collisions after normalizing (`upload-name-collision`, new API error code with messages). `orderParts` (browser + API) uses it. The app's file picker still filters `.yaml,.yml` (UI engineer: add `.txt`). |
| REQ_YAML_PARTS_FORMAT | Done | Header `part {plan, delivery, name, index, total}` and footer `end {delivery, index, total, steps, lines?}` as the last key; integrity by counts (no hash, documented). `splitPlanIntoParts` + `renderYamlPart` split by whole steps, a line continuing by uid. |
| REQ_YAML_PARTS_IMPORT | Done | Missing, repeated, cut (no footer / counts), foreign plan or delivery, mixed version and misnamed parts are refused with file + line + column before anything is applied; ordered by internal index; cross-part references resolved; the same preview as the single file (test). |
| REQ_UPDATE_NO_DELETE | Done (core) | `mode: update` (replaces the previous version `mode: lines`): field-level merge by uid/key, absence keeps everything, explicit `delete: [{uid, kind}]` with consequences (`UpdateReport.deleted`, detached references). Limitation: a field cannot be cleared by an update file (absent = kept); the editors do it. The server must ask a specific confirmation for deletions. |
| REQ_DOC_SCHEMA | Done | `docs/format.md` rewritten for the format of the app (every concept, limits, parts, update, private sections, DST policy); its field reference (every field: type, required, values/limits, description with defaults and units) is generated from the specification by `npm run schema` and a test fails when it is stale; JSON Schema regenerated. |
| REQ_SCALE_DATA | Done | `buildPlanIndex` (one pass) + incremental helpers + `listAffected`; the pruning pass of the evaluator is now linear and the cycle searches iterative (no deep recursion, no quadratic path copies). Timings recorded by the test: 16,384 nodes read ≈ 0.34 s, validate ≈ 0.53 s, evaluate ≈ 0.09 s, index ≈ 0.01 s; 5,001 nodes full index 2 ms, incremental edit 0.09 ms (this machine, shared with other agents). |
| Assistant output limit | Done | `ASSISTANT_NODES_PER_FILE = 10_000`; `YAML_PARTS.splitAt` is its alias (the Word text now says 10,000; the docs test was adapted). |
| REQ_DOING_MODEL | Done (core) | `phase: 'doing'` + `startedAt` (kept as history); doing never satisfies a requirement; start/pause/complete intents; YAML `status: doing`, `started_at`. Persistence of the new record fields is the server's (see integration). |
| REQ_CANCEL_NODE | Done | Cancelled ≠ failed ≠ done; successors excluded vs. `or` alternatives still open (`previewTransition(...).effects.nowExcluded / stillOpen`); uncancel. |
| REQ_FORCE_STATE | Done (core) | `ALLOWED_STATES` per kind; `previewTransition` (broken rules, confirmable exceptions, unforceable rules with the upstream explanation, effects, ops, digest) and `validateTransitionCommit` (re-check against a revision: `needs-reconfirm`); the record keeps `exception {rules, at, reason}`. Audit persistence is the server's. |
| REQ_TIMERS_FORCE | Done (core) | `previewTimerAction` (complete early = `timer-early` exception, cancel keeps the result at its time, undo back to schedule). |
| REQ_TIMERS_AUTO | Done (core) | `computeTimerDue` (deterministic due instant), `listDueTimers` with `jobKey = uid:iteration`, idempotent `planTimerCompletion`. The job, claims and restarts are the server's. |
| REQ_PRIORITY_EDIT | Done | `very_high, high, normal, low` on lines and steps; steps inherit; `resolveEffectivePriority`, `NodeEval.priority/priorityInherited`; i18n names in 5 locales; app CSS/marks adapted minimally. |
| REQ_PRIORITY_HIGHLIGHT | Done | `isEventHighlighted` / `isStepHighlighted`: 168/48/24/6 h, inclusive at the window start, terminal excluded; table tests before/at/after for every level. |
| REQ_DECISION_ROUTES_MODEL | Done | `selection: single | multiple`, chosen set, membership evaluation, `closed`; incompatible cardinality is a validation issue and counts no option until resolved. |
| REQ_DECISION_DISCARD_MODEL | Done | Discards apart from chosen, never close a decision (even with one option left), restorable; options must exist, sets never overlap. |
| REQ_PARTIAL_MODEL | Done | `quantity {unit, required}`, contributions by id (exact decimals), `ID>=N` / `ID>=N%` inclusive, partial ≠ total, AND/OR, removal lowers it. |
| REQ_MONEY_MODEL | Done (core) | Exact minor units per currency, `available/reserved/paid/expected`, payment opens only with confirmed payment, `PAGO.available`, no implicit mixing, conversion with rate + date (half-even), `reserveFunds` (pure). The atomic DB reservation is the server's. |
| REQ_RECURRENCE_MODEL | Done | One node per series, IANA zone, start/until/count/exceptions keyed by original start, stable keys, expansion on demand, DST policy (gap → forward, repeated → earlier) documented; tests in several process TZs. |
| REQ_RECURRENCE_COMPLETION | Done (core) | One result per occurrence key (upsert), daily quota by local date; `occurrence` intent. Unique DB row per occurrence is the server's. |
| REQ_LOOP_RECURRING | Done | Recurrence on the same node with per-occurrence identity and results (history kept); accidental requires cycles still rejected. |
| REQ_LOOP_EXIT | Done | `retry {exit, until, max_attempts}`, attempt history, bounded attempts, exit by condition; rejects no exit, self exit, exit that does not require the step, condition depending on the loop. |
| REQ_MATH_ACCOUNTS | Done | `evaluateCountGoal` (1 ≤ n ≤ m, each opportunity once, achieved/viable/impossible); 5-of-7 tests. |
| REQ_MATH_EXPIRY | Done (core) | Periods `[start, end)` in the series zone (weeks across DST), `closeGoalPeriod` result apart from occurrences. Storing the closed result is the server's. |
| REQ_DATES_BUSINESS_DAYS | Done | `X.done + N bd` from the day after the effective completion, workdays + holidays, pending while not done, recalculated on correction; milestones/junctions now get the completion instant of their joint condition. Limitation: step dates use the device's local zone (the previous version behaviour); only recurrences use IANA zones. |
| REQ_BLOCKING_MODEL | Done | `blocks {targets (lines/steps), reason, when: window|doing}`, `exclusive: KEY`; cycles controller ↔ target rejected; controller exempt from its own rule. |
| REQ_BLOCKING_EVAL | Done (core) | Window `[from, to)`, doing activation, several sources until the last ends, XOR with at most one occupant (earliest doing, else the only active window), overlapping imported windows = conflict (warning + time_conflict, no occupation). Automatic completions (milestones, waits, `auto_complete`, retry exits, measures, series) that happen while a block is active are held back until the release (`held`; extra passes only when something is held, settled on the history when they cycle); earlier ones are history. Atomic acquisition across replicas is the server's. |
| REQ_SUBGOAL_MODEL | Done | `groups` with `parent`/`order`, `step.group`; containment validated apart from requirements (unknown, cycles, depth 16); aggregation policy; edit ops create/update(move)/reorder/delete (content moves to parent); delete preview. |
| REQ_ANALYZE_REQUIREMENTS, REQ_EXPLAIN_BLOCKERS | Done | Memoized upstream walk, cycle cut, AND gathers, OR keeps alternatives; cause kinds incl. waits, event blocks, XOR, discards, partial, payment, overdue; topological plan in stages. The spec example produces exactly `[C ‖ D] → [B] → [A]`. |
| REQ_RECURRENCE_CALENDAR (data) | Done | `buildOccurrenceEntries(from, to)`: half-open, exceptions applied before filtering, moved-in occurrences, far future and year boundary, independent of the server month. |
| REQ_CALENDAR_REAL, REQ_CALENDAR_CONVERGENCE (data) | Done | `buildRealSummary`: confirmed pending work, chosen alternatives (single and multiple), possible branches hidden, «Decide for E» dated with the decision's date or undated, dedupe by decision + destination uid. |
| Classification (request «Eventos y diagrama») | Done | `classifyNode` / `classifyOccurrence`, eight categories with documented precedence (table test); `m.areas.core.categories` in 5 locales. |
| Blocked > 3 days (request) | Done | `isBlockedBeyond` with `estimateEarliestAvailability` (provable lower bound; exactly 72 h is not more). |
| Private export sections (request) | Done (core) | `private {shares, notes, objects}`: sanitized reading, rendering, re-import merge (upsert by token/uid, never reactivate revoked/expired, authorised keys only); exposed as `LoadResult.privateSections`, never in the stored document. Wiring is the server's. |
| Edit operations (REQ_EDITOR_BASE) | Done (core) | One pipeline `checkEditOps → applyEdits → loader`; every this version step field through `step.update`; group ops; progress via intents (validated from the network by `validateIntent`). |
| Examples | Done | `la-marea-inversa` (owner plan converted to the format of the app keeping its uids: 1,502 nodes, 0 issues) and 7 focused examples (blocking + XOR, n-of-m goal + retry + business days, money + partial, multiple decision with discards, nested groups, delivery in parts + single equivalent, update with explicit delete); the six classic examples moved to the this version priorities. All load with no problems in the tests. `prompt.docx` not generated (Word engineer). |

## Tests added or adapted

New files (core): `req` (2), `diagnose` (3), `states` (14), `decisions-measures` (13),
`blocking-priority` (15), `series-groups` (13), `calendar-scale` (12), `examples` (6),
`format` (3), `recurrence` (21), `goals` (12), `quantity` (12), `money` (14), `names-bytes` (8),
`private` (14). Rewritten for this version: `limits` (10), `parts` (20, +13 envelope tests); adapted:
`loader` (update mode instead of `mode: lines`, this version priorities). Backend tests adapted where this version
deliberately changes behaviour: priorities in `plan.test.ts`, parts with headers/footers and
`mode: update` in `upload.test.ts`, the 10,000-node split in `docs.test.ts`.

## Configuration, environment, endpoints

- New config file `shared/config/src/format.ts` (exported from `@plan/config`); `plan.ts`:
  `LINE_PRIORITIES` = `PRIORITY_LEVELS`, `YAML_PARTS.splitAt` = `ASSISTANT_NODES_PER_FILE`.
- **No new environment variables. No new endpoints.** (`MAX_UPLOAD_KB`'s default stays the server
  engineer's: the core default is `FILE_LIMITS.yamlBytes` = 64 MiB.)

## Edits outside the area (minimal, to compile and keep tests green)

- `backend/src/services/plans.ts`: `'lines'` → `'update'` (3 comparisons).
- `shared/core/src/api.ts`: `UploadPreviewResponse.mode: 'full' | 'update'`, new API error code
  `upload-name-collision`, `validateIntent` for the this version intents.
- `app`: `edits.ts` (`setPriority` typed with `LinePriority`), `Diagram.tsx` (priority marks),
  `index.css` (selectors `prio-very_high`/`prio-low`), `PlanRoutes.tsx` (`mode === 'update'`),
  `DeleteDialogs.tsx` (sentences for the new detach kinds).
- i18n big locale files: `priority` names/hint, new `issues`, `intents`, `exprErrors`
  (`invalid-threshold`) and `errors` (`upload-name-collision`) entries in all five locales.

## Integration points for other areas

- **Server:** persist the this version `NodeRecord` fields (phase, startedAt, phaseAt, chosen, discarded,
  closed, contributions, money, occurrences, attempts, exception) — `node_state` has only basic columns —
  and use `applyDeclaredState` in `applyDeclared`; run `validateTransitionCommit` in the write
  transaction and store the audit; timer job with `listDueTimers`/`planTimerCompletion` and a unique
  `jobKey`; atomic XOR occupancy and money reservations; unique row per occurrence result and per
  closed goal period; require a confirmation for `UpdateReport.deleted`; measure raw bytes before
  decoding; wire `privateSections` (export with `renderYaml({ privateSections })`, re-import with
  `mergePrivateSections`).
- **Word:** describe the format of the app from `docs/format.md` (update mode with `delete`, parts with
  `part`/`end`, 10,000 nodes per file, this version fields); the current Word text still describes `mode: lines`
  and `remove_lines` (its test only checks those strings exist).
- **UI:** accept `.txt` in the YAML picker; use the shared predicates (§5 of the contract), the
  calendar data functions, the explanation stages and the transition preview; show the new issue codes.

## Known limitations and not verified

- Step dates (not recurrences) keep the previous version's semantics: resolved in the local zone of the device that
  evaluates them; `plan.zone` only defaults recurrences.
- An update file cannot clear a single field of an existing step (absence keeps it); full replacement
  or the editors can.
- The owner example was converted faithfully (format number); its exclusivity emulated with
  `blocked_if` was not remodelled with `exclusive`.
- Timings depend on the machine (it was shared with other agents during the run).
- Not verified: anything with a real database, replicas, a browser or a device (no Docker, by brief).
