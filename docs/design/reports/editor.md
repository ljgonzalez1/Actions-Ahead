# Report · area editor (branch `area/editor`)

Scope: the node editor (both modes), the wizard's step creation, the sheet of a step (state, decision,
money/partial progress, box path; the neighbours section stays the diagram's), the shared controls
under `views/ui/controls/**`, the editor-mode row of Settings, and `m.areas.editor` in five locales.

**State at the end:** `npm run typecheck` clean; `npm test` green — core 376, i18n 86, backend 365,
app 470 (+1 skipped; baseline 357 → **113 new tests**). `vite build` of the app succeeds. No new
dependency, no new environment variable, no new endpoint, no Docker run. Nothing was verified in a
real browser or device (see «Not verified»).

## Steps

| Step | State | What was done / why not |
|---|---|---|
| Integration with the diagram menu | Done | `installStepCommandActions()` (mounted by `StepCommandHost` in `UserApp`) registers `registerNodeAction`: start (progress ≠ doing), pause (doing), cancel (hint = `previewTransition(...).effects`: «Leave the route» vs «Still open through another route»), undo the cancellation, mark as failed, and the forced variants; a rejected item is disabled with the `planIntent` text. Same list (`views/sheet/stepCommands.ts`) in the sheet (`StepState`) and the editor (section «State»). |
| REQ_DOING_UI | Done (UI) | State badge from `classifyNode` (doing / done / waiting / failed / cancelled… each with its own colour, icon and text), «since» for doing, «Waiting to be sent» for local changes, the result of the last command (rejected by the server → said next to the controls; saved offline → said). Undo for start/pause/cancel/uncancel through `pushUndo`. |
| REQ_CANCEL_NODE | Done (UI) | Cancel opens a dialog with its effects before anything is sent; closing keeps the state; uncancel offered on a cancelled step. Notes are never listed as effects. |
| REQ_FORCE_STATE, REQ_TIMERS_FORCE | Done (UI, on the server's routes) | When `planIntent` rejects and `previewTransition` has only confirmable rules, «Start anyway…» / «Mark as done anyway…» / «Complete before its time…» (a wait before its time always goes through the exception). The dialog lists the broken rules (`m.areas.core.rules`), the effects, an optional reason, and an explicit «I understand» switch; unforceable rules show the staged plan instead. Commit = `POST /api/state/transition` (op route) `{ nodeId: <uid>, to, confirmed, digest, version, reason }` as the server area implemented it; 409 `transition-reconfirm` / `state-conflict` → the server's preview (`POST /api/state/transition/preview`, uids mapped back to keys) is shown and confirmed again with its digest; `transition-forbidden`, `transition-not-allowed`, `exclusive-occupied` → explained, nothing sent again; offline it is not sent (needs connection). Not run against the real server (the routes are on another branch). |
| REQ_EXPLAIN_BLOCKERS | Done (UI) | `BlockExplanationView`: the rule, the stages of `explainBlock` (parallel steps, «only needs time», until when), each step a `navigateToUid` link, open alternatives, «impossible». In the sheet («Why can’t it be done…?») and inside the forced dialog. |
| REQ_EDITOR_BASE | Done | One typed draft (`views/editor/draft/draft.ts`) and one command (`buildDraftCommand` → `checkEdit` while typing → `applyEdit`) for create and edit, both modes. Hidden values stay in the draft and are not sent; uids for boxes and blocking targets, keys in the document. `StepEditor.tsx` (the previous version) was replaced and removed. |
| REQ_EDITOR_SIMPLE | Done | Default mode: stages type → location → properties → requirements → review (stepper with error/warning marks, back/next, nothing lost); missing answers said when a stage is left or on save; extra fields under «More options» (never removed: parity). Review lists what will be saved with «Change» per answer. The wizard's step mode now opens this editor; the line wizard stays. |
| REQ_EDITOR_ADVANCED | Done | Sections basics, connections, dates, options, amounts, rules, checklist, details, files, more, state; errors next to their fields and counted on the tabs; «Save» focuses the first field with an error (opening a closed «More options»). |
| REQ_EDITOR_TUNING | Done | Settings → Appearance: «Show the advanced settings in the editor» (`EditorModeSetting`, device preference `editorMode` of the offline area: per device, default simple); the same switch in the editor toolbar; an open editor changes presentation keeping draft, place, unfinished texts and errors (`switchMode`). |
| REQ_EDITOR_QA | Partial | Parity matrix (3 rows: multiple decision in a sub-box with a business-day date, payment + blocking + XOR + new box, edit with a range across midnight + inheritance): same command, same draft checks, same core check from the guided order (with going back), the direct order and a switch halfway. Recurrence, goal and retry are **not editable in either mode** (kept untouched on save), so «every field of the schema» is not complete. No E2E. |
| REQ_SLIDER_VIEW / _EDITAR / _SINCRONIZAR | Done (models + UI) · not verified on devices | `rangeModel.ts`: wall-clock values (days or minutes, DST-safe), scales with steps per span, WAI-ARIA keys from the exact value, no crossing (the moving end stops and says why), limits as marks with warnings, `17:30 ± 1 h` = 16:30–18:30 (window = not before / soft deadline, never the duration), skipped/repeated hours named, all-day never gets a time, relative dates only converted on an explicit button. `RangeSlider` (multi-thumb, pointer + keyboard, Escape cancels a drag, preview while dragging, «back to the previous value»), `DateRangeControl` with the browser's exact date/time fields (incomplete input kept, last valid value drives the slider). |
| REQ_MONEY_CONTROLS | Done | Editor: money (exact amount, currency, payment/funds) or quantity. Sheet (`AmountProgress`): required, available, reserved, free, paid, expected and missing apart; record an entry with slider + exact field (thousands/decimal marks read safely, decimals of the currency enforced, excess kept and marked); the effect is simulated first (requirement met / stops being met, steps that open or must wait); removing an entry a dependency needs asks first. |
| REQ_NEW_CONTROLS_QA | Partial | Unit tables: 0 / partial / exact / excess / invalid / reduction below a threshold, contributions at 4.9 / 5 / 10 of a 50 % threshold, slider edges, DST, midnight. No E2E nor device runs. |
| REQ_DECISION_ROUTES_UI | Done | Single/multiple on create and edit; radios vs checkboxes; provisional selection apart from the saved one; «Confirm N routes» with its effects; Cancel returns to the saved one; «selection complete» for multiple. Reducing multiple → single with several routes chosen asks which one stays (progress of each branch shown; the route is kept with a `choose-many` intent before the edit). |
| REQ_DECISION_DISCARD_UI | Done | Discard / Restore on each row (the same button: focus stays), discarded rows struck and dashed, all discarded → said, nothing chosen; discarding a branch with steps asks first, naming the steps with progress. |
| REQ_SHORTCUTS_DECISIONS_QA (decision part) | Partial | Model tests: successive discards to none, restore, one/several routes, close, cardinality change with progress. Keyboard/E2E part not done. |
| REQ_PRIORITY_EDIT | Done (UI) | Very high / High / Normal / Low or «Like its line (level)», the inherited level and line shown, «Use the line’s priority again» (sends `priority: null`). Lines keep their selector in the line editor. |
| REQ_BLOCKING_UI (editor) | Done | Manual block, `blocked_if` (under More options in the guided mode), blocking event (targets by uid among lines and steps, reason, when: default/doing/window), XOR key with the plan's existing groups; self-target refused. Not added to the line editor (the format puts blocking rules on steps). |
| REQ_DATES_BUSINESS_DAYS_EDITOR | Done | «Business days after completing a step» in every date of a step (both modes): step by uid, integer N ≥ 0 (N = 0 kept as `X.done + 0 bd`), preview with the plan's workdays/holidays from the real completion, pending state, skipped days and holidays listed; self and later steps (a circle) refused. |
| REQ_SUBGOAL_EDITOR, REQ_SUBGOAL_QA | Done (editor) | In both modes: choose a box (path), or create a new one inside another. Box editor (`openEditor({ kind: 'group', uid })`, from the box path of the sheet): name, container (never itself or a descendant), position with a preview «in A › B, position 2 of 3», delete with its preview (content moves to the parent). Tests with three levels and a connection across branches. |
| REQ_NAVIGATE_ON_CREATE | Done | After creating: `navigateToUid(uid, { sheet: true, keepView })` with the uid from the server's `uidMap`. Offline creation is refused by the offline contract (creating needs the connection): the draft stays with «Try again». |
| Calendar «Crear evento» entry | Done | `openCreateNode(opts)` in `views/editor/createNode.ts` (date, time, end, all day, duration, zone → device wall time, line, tab, box, title, `returnTo { view, onCreated, onClosed }`); told to `views`. |

## Tests added (app/test)

`editor-commands.test.ts` 18 · `editor-decisions.test.ts` 14 · `editor-draft.test.ts` 29 (incl. the
parity matrix) · `editor-controls.test.ts` 25 (sliders, money, business days) ·
`editor-groups-amounts.test.ts` 16 · `editor-flows.test.ts` 11 (runtime of the commands with spies,
`openCreateNode`, zone conversion, server-rendered ARIA markup). No jsdom: models are pure and the
markup is checked with `react-dom/server`.

## Edits outside the area (minimal)

`app/types.ts` (`CreateNodeRequest`; `EditorTarget` + `create`, `group`, step tab `state`),
`views/shell/UserApp.tsx` (mounts `StepCommandHost`), `views/panel/SettingsSection.tsx` (2 lines:
import + `<EditorModeSetting />` at the end of «appearance»; told to `flows`), `views/ui/Field.tsx`
(optional `id` of `TextField`). i18n: only `messages/areas/editor.ts`.

## Integration points

- **server:** the client of the transition routes uses local mirrors of `TransitionPreviewInfo` /
  `TransitionCommitRequest` / `TransitionCommitResponse` (`views/sheet/stepCommandRunner.ts`); after the
  merge replace them with the `@plan/core` types and, if wanted, show `GET /api/state/:uid/audit` in the
  sheet (not done here).
- **views:** Kanban drops → `registerForcedTransitionHandler((r) => requestForcedTransition(r))`;
  calendar: replace `openCreate(proposal)` of `AgendaView.tsx` with `openCreateNode` (views' report has
  the exact call). State badges use the views tokens `--cat-<category>` (fallbacks with the same values).
- **diagram (now views):** the menu's plain «Complete» of a wait before its time still passes
  `planIntent`; `QuickCreate` keeps its own form (could call `openCreateNode`).
- **core:** `planIntent` accepts start/check with a future «not before» (and a wait before its time)
  while `previewTransition` lists `not-before` / `timer-early`; the UI follows `planIntent` except for
  waits (exception). Worth aligning.

## Known limitations / not verified

Recurrence, goal and retry not editable (preserved). Pointer drag, focus return, screen readers,
small phones (375×667, 360×640) and desktop (1366×587) were **not verified in a browser**; DST notes
use this device's zone; `tabUid` of a creation request does not reorder the lines (the open tab does).
