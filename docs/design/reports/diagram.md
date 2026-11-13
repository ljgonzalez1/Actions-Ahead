# this version report · diagram area

Branch `area/diagram`. Scope: the diagram (menus, selection, rendering at scale, labels zoomed out,
PNG), the keyboard command registry and key map, navigation by uid, neighbours in the sheet of a
step, the shortcut settings, and the pure insert-on-edge of `@plan/core/edit`. The contracts other
areas use are in [`docs/design/contracts/diagram.md`](../contracts/diagram.md).

`npm run typecheck`: clean. `npm test`: green (see «Tests» for the counts and one flaky backend
suite under load).

## Owner's request (prompt.md) — these override the spec

| Item | Status | What was done |
| --- | --- | --- |
| Remove the line animations | Done | The triangles that moved along the routes are gone: `FLOW_FX`, `flowMarks`, the `FlowItem` scene, the `.track-flow` paths and their CSS/keyframes, and the `flowStart` distances of the layout (computed only for them) were removed. The «roadblock» mark pulse (`mark-pulse`) was removed too, so every track is static. The canvas layer stays **only for the halos** of the steps that can be done: drawn there they cost one pass per frame at 30 fps instead of a CSS animation per halo that restyles and repaints the SVG (its SVG fallback is kept). Tests adapted in `app/test/fx.test.ts` (no fill, no flow in the scene). |
| Ctrl/⌘-click selects several steps to complete them (desktop) | Done | `app/selection.ts` (store, preview, `completeInOrder`), `views/diagram/SelectionBar.tsx` (count, «Complete them», «Clear», Ctrl+Enter, report dialog). Ctrl-click on Windows/Linux, ⌘-click on Apple devices, mouse/pen only, never in the phone presentation. Completion: one request per step **in the plan's order** through `runIntent` (each with its own op id, same rules, confirmations and future offline queue), each step re-checked right before it is sent; the first unconfirmed one stops the rest. The report lists every step not completed with its reason (requirement, block, checklist, a value to enter, a late confirmation, read only, not confirmed, not attempted); those stay selected to retry. Undo unchecks the ones completed. |
| No key map while a step is selected; Escape deselects (desktop) | Done | `keyMapSuppressed()` (selected step, several selected, a dialog, recording keys, phone presentation). Escape (`closeActivePanel`) clears the multi-selection first on the desktop, then the highlight, the sheet, the section; on phones it never touches it. |
| Mark a task as done from the circle of its node | Done | `views/diagram/circle.ts` + a hit circle (`data-check`, 1.25 × the icon, pointer only; Space keeps doing it from the keyboard). Available → completes (with undo); done → unchecks (the notice offers undo); a value or a late confirmation → the normal dialog; anything else → nothing is sent and a notice says why, with «Open details». A shared link only explains. |
| Labels visible and legible further out | Done (not verified visually) | See REQ_TYPOGRAPHY_ZOOM. |
| Rebind shortcuts from Settings, detect conflicts, show current keys in the help | Done | Settings → «Shortcuts» (`views/panel/ShortcutSettings.tsx`, new folder `shortcuts`). Recording, refusal with the reason (another command — numpad twin included —, kept by the browser/system, typing keys, fixed keys), per-command and global reset, a warning when two commands share keys. Kept per device (`devicePrefsAdapter.ts`, localStorage now; integration point below). The key map and the settings show the current keys. |
| PNG with a completely opaque background, margins included | Done | `lib/exportPng.ts`: the background of the theme is made opaque (`parseCssColor`, `opaqueColor`: translucent colours composed over the solid theme colour, unreadable/transparent replaced), the canvas is created with `{ alpha: false }`, filled first, and the drawing goes on top (`rasterizeOpaque`). Tested on a pixel buffer (software canvas, source-over) in light and dark, scaled and fractional sizes: every alpha is 255. |

## Spec steps

| ID | Status | Notes |
| --- | --- | --- |
| REQ_MENU_NODE | Done | `ContextMenus.tsx` `NodeMenu` + `nodeActions.ts`: open, complete/uncheck (with the unlock preview and the rejection reason), choose (decisions), edit, duplicate, requirements and next steps, highlight connections, copy a link, undo the last change of the step, delete. Right click acts on the step under the pointer by **uid** (resolved again at each render: renamed/removed meanwhile is safe). «Cancel» of a step and «doing» are not in the model of this branch: the core area adds them with `registerNodeAction` (integration point). |
| REQ_INSERT_NODE | Done | Pure `shared/core/src/edit/insert.ts` (AST substitution of only that reference, options and labels moved to the new node, critical style kept, atoms under `not` untouched, soft «suggested» and implicit start connections handled) + `QuickCreate.tsx` (types incl. decision and event-with-date, target line, proposal before/after, live check with `checkEdit`, one batch through `applyEdit`, the form kept on refusal). 31 table tests incl. A=«Sí» inside AND/OR, a cycle rejecting the whole batch, a key already taken, stale connection. |
| REQ_MENU_LINE | Done | `LaneMenu` (extended): «Create a step here» (line preselected, the step above the pointer proposed as requirement), collapse/extend, move left/right, the existing line tools. The line under the pointer is used even with another one selected; menus are clamped to the viewport. |
| REQ_MENU_BACKGROUND | Done | `BackgroundMenu`: create a step (the column under the pointer, else the dialog asks the line), create a line, fit, order of the lines. The proposed requirement is shown and can be unticked before saving; cancelling changes nothing. |
| REQ_MENU_ACCESSIBLE | Done | One menu for right click, Shift+F10, the Menu key, the ⋮ buttons (sheet of a step, line head, map controls) and long press. WAI-ARIA menu: focus to the first item, arrows/Home/End, Escape/Tab close and the focus goes back (`returnFocus`); unusable items stay focusable (`aria-disabled`) and show why. |
| REQ_MENU_LONG_PRESS | Done | `longPress.ts`: touch only, 520 ms still within 10 px; cancelled by early release, moving, a second finger, pointercancel; opens once at the first touch point; the browser's own contextmenu and the release tap of that gesture are swallowed. iOS callout disabled on the diagram. |
| REQ_TOOLS | Done | Copy a stable link (`/?step=<uid>`, opened by the existing `openFromUrl`), highlight of the connections (shared store, chip to clear, Escape), go to either end of a connection, undo/redo (`undo.ts`) with a revision re-check: an entry whose result was changed afterwards is refused with the reason, never applied over later work (tested). |
| REQ_ORDER_CRITERIA | Done | `laneOrder.ts`: plan order, priority (schema order), name (`Intl.Collator` of the interface language, base sensitivity, numeric), manual; ties stable; active criterion in the menu title and the button label; restore; per device and plan. Layout gets `columnOrder` (columns only move). |
| REQ_ORDER_ARROWS | Done | Move left/right among the lines shown (filtered tab), hidden lines keep their place, ends disabled with a reason, announced to screen readers, keyboard via the menu. |
| REQ_GRAPH_NEIGHBORS | Done | `neighbours.ts` + `views/sheet/Neighbours.tsx` in the sheet: requirements and next steps with title, option, line, the tab that shows it (or «main tab»), critical/suggested/loop, a filter from 8 neighbours (accents and case folded), bounded height, one click = `navigateToUid` (tab, collapsed line, zoom, sheet); gone neighbours disabled with «No longer available». 100 requirements + 50 successors tested (also inside a 5 001-step plan). |
| REQ_NAVIGATE_ON_CREATE | Done | `navigate.ts` (API in the contract). Used by the menus, QuickCreate, duplicate and the neighbours. The diagram follows the step while the layout moves and gives it the keyboard focus. Other creation flows (wizard, editor, calendar, search) should call it: integration point. Offline-pending steps: not handled here (offline area). |
| REQ_SHORTCUTS_DEFINE | Done | Declarative registry (`shortcuts.ts`), the this version table in `commands.ts`. |
| REQ_SHORTCUTS_IMPLEMENT | Done | Dispatcher: Digit/Numpad, printed letter + physical key, repeat and IME ignored, text fields and dialogs respected, `preventDefault` only when a command runs, one action per gesture, Ctrl+S through `registerSaveTarget` (editors and QuickCreate; notes keep their own handler) without double submission. Ctrl+S outside any form says so (it is handled, so the browser's «Save page» never opens). |
| REQ_SHORTCUTS_CTRL | Done | `keyHold.ts` (650 ms; cancelled by release, another key, pointer movement > 4 px, click/wheel, blur, hidden page, a lost keyup) + `KeyMapOverlay.tsx`, mounted only when shown and not in the phone presentation; it takes no focus nor pointer. |
| REQ_SCALE_MEASURE_NODES | Done (Node) | Stages instrumented with User Timing (`perf.ts`, render stages). Measured in Node 24 (below); no browser was available, so composition/paint/frames are **not measured**. |
| REQ_SCALE_LOAD_BATCHES | Partial | Evaluated with the measurements: at 5 001 steps reading+validation+layout take ~0.35 s in Node, while drawing is what grows on screen, so the batching is done at drawing time (stages + culling); data is still loaded whole (validation needs the whole plan anyway). |
| REQ_SCALE_RENDER | Done | `spatialIndex.ts` (uniform grid, wide items apart) for culling and hit tests; identical results to the plain scan (tested on random rectangles). Culling per view: 0.07 ms vs 0.5 ms at 5 001 steps, 0.12–0.29 ms vs 3.2–6.9 ms at 20 000. |
| REQ_RENDER_PHASES | Done | `renderPhases.ts`: lanes → groups → boxes → edges → titles → texts → thumbnails from 400 steps, yielding between stages (rAF + task), a new tab or plan cancels stale work, a live change of the same view does not restart, a focused step forces the rest; selection/focus/zoom untouched. «groups» passes at once until sub-boxes exist (REQ_SUBGOAL_*). |
| REQ_SCALE_QA | Partial | Synthetic plans (`app/test/synthetic.ts`): 1 000, 5 001, 20 000 steps with the same link density, 5 001 heavy, a hub with 100 requirements and 50 successors. Desktop/mobile browser comparisons not done (no browser). |
| REQ_TYPOGRAPHY_ZOOM | Done, not verified visually | Appearance threshold kept separate from sharpness: titles now stay readable below `ZOOM.farLevel` as one big title per station (`farTitle`, as large as the box allows, one or two lines, weight 640, a halo stroke of the card colour, `text-rendering: geometricPrecision`), down to `LABEL_ZOOM.hideTextZoom` 0.14 (the previous version hid every text at 0.42 and every content at 0.32). The layers are committed at whole pixels (no fractional translation of the text). The bundled Roboto Flex subset has only the `wght` axis, so `font-optical-sizing` cannot change anything: noted, not used. 1×/2×, light/dark captures **not made** (no browser). |

## Tests added (Vitest)

| File | Tests | What |
| --- | --- | --- |
| `shared/core/test/insert.test.ts` | 31 | AST substitution tables, document forms, the batch validated as the server does, errors |
| `app/test/shortcuts.test.ts` | 20 | chords, reserved combos, dispatcher (repeat, IME, text, dialog, phone, availability, preventDefault), rebinding/persistence/conflicts, Ctrl+S double submit, Shift+F10 providers |
| `app/test/keyhold.test.ts` | 10 | fake timers: short/held Ctrl, Ctrl+key, Ctrl+Shift, pointer, click/wheel, blur without keyup, repeat, suppressed (phone / selection) |
| `app/test/selection.test.ts` | 12 | selection + Escape (desktop/phone), key map suppression, bulk preview and ordered completion with failures, circle rules |
| `app/test/diagram-tools.test.ts` | 28 | ordering, spatial index vs scan, hit test, long press, render stages, neighbours (100/50), undo/redo conflicts, far titles |
| `app/test/navigate.test.ts` | 6 | tab/line/group opening, back stack, missing/archived/not shared |
| `app/test/png.test.ts` | 5 | colour parsing, opaque background, pixel buffer alpha = 255 (light/dark, scaled) |
| `app/test/scale.test.ts` | 2 (+1 bench) | 5 001 steps stages and culling; hub neighbours; `AP_BENCH=1` prints the table |
| `app/test/fx.test.ts` | 15 (was 19) | adapted: this version removes the moving marks deliberately (4 tests of the triangles removed, drawing/scene tests rewritten) |
| `shared/core/test/features.test.ts` | 1 adapted | the layout no longer has `flowStart` |

Counts after the change (last full `npm test`, all green): core 197 (was 166), app 157 + 1 skipped
bench (was 78), i18n 24, backend 148. In one earlier full run two timing-based backend suites
(`ops.test.ts`, `attachments.test.ts`) failed while other engineers ran their suites on the same
machine; they pass on their own (30/30) and in the last full run. This branch does not touch them.

### Measurements (Node 24.13, Apple M5, other agents running at the same time — noisy; ms unless stated)

| Steps | YAML | read | load (read+validate+compile) | validate+compile (document) | evaluate | layout | index | cull/view indexed | cull/view scan | drawn per view | heap kept |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 000 | 79 kB | 17–28 | 35–41 | 14–18 | 5–7 | 12–14 | 0.5 | 0.05–0.09 | 0.09–0.13 | 951 of 2 218 | 9.8 MB |
| 5 001 | 401 kB | 78–105 | 177–268 | 80–156 | 39–245 | 75–207 | 1.5–9 | 0.07–0.24 | 0.47–0.94 | 1 297 of 11 191 | 47.7 MB |
| 5 001 heavy | 3 956 kB | 287–327 | 405–430 | 109–131 | 42–54 | 101–155 | 1.9–2.7 | 0.05–0.09 | 0.5–0.71 | 864 | 92.1 MB |
| 20 000 | 1 643 kB | 368–500 | 1 045–7 802* | 383–1 504 | 329–1 154 | 352–1 365 | 9–30 | 0.12–0.29 | 3.2–6.9 | 1 313 of 44 852 | 192 MB |

Three runs; heap with `--expose-gc` (*the 7.8 s run is the one with a forced collection before
each reading). Reading: the cost grows with the number of identities and connections, not with
the weight of their texts (5 001 heavy: 10× the YAML, +60 % load, same layout order); drawn per view
stays ~1 300 items whatever the size thanks to culling, and the index keeps that query flat. The
browser drawing itself (React render, style, paint) was not measured.

## Configuration, endpoints, environment

- New `shared/config/src/diagram.ts`: `KEY_MAP`, `LONG_PRESS`, `CONTEXT_MENU`, `SPATIAL_INDEX`,
  `RENDER_PHASES`, `LABEL_ZOOM`, `CHECK_CIRCLE`, `NEIGHBOURS`, `NAVIGATION`, `LANE_ORDERS`.
- `client.ts`: `FLOW_FX` removed; `SETTINGS_FOLDERS` gets `shortcuts` (accepted by the backend, which
  validates folders against that list).
- No new endpoint, no new `.env` variable, no new dependency (icons from the Font Awesome packages
  already installed).

## Edits outside the area (minimal, for integration)

`views/ui/Menu.tsx` (focus return, focusable disabled items with a visible reason),
`views/editor/Shell.tsx` (Ctrl+S save target), `views/shell/UserApp.tsx` (installs the commands and
the key map; its own Escape handler moved to the registry), `lib/icons.ts` (5 icons),
`views/panel/SettingsSection.tsx` (shortcuts folder only), `views/sheet/NodeSheet.tsx` (neighbours
section and the ⋮ menu button), `shared/core/src/edit/index.ts` (export), `shared/core/src/layout`
(`columnOrder`, `flowStart` removed), `styles/index.css` (flow rules removed, a this version section appended at
the end), `shared/i18n/messages/areas/diagram.ts` (all strings, five locales).

## Integration points

- **Offline:** `setDevicePrefsBackend()` for the per-device preferences (shortcut bindings, line order).
- **Core:** cancel / doing actions of a step → `registerNodeAction`; an `event` step type, if added,
  can replace the «event = step with a date» of QuickCreate; groups → `registerAncestorExpander` and
  the «groups» render stage.
- **Views (Kanban, calendar):** register the Kanban hotkey with `registerCommand`; event forms with
  `registerSaveTarget`; open steps with `navigateToUid` (also the search, REQ_SEARCH_UI).
- **Editor / wizard:** after creating a step call `navigateToUid` with the returned uid.
- **Shared links:** the command registry is installed in `UserApp` only; in `ShareApp` the diagram
  menus work with the mouse and long press, but Shift+F10 and the key map are not installed.

## Known limitations and not verified

- No browser was available: typography captures (1×/2×, light/dark), long press on real touch
  devices, real-canvas PNG export, frames and paint cost, and the browser combinations
  (e.g. Firefox's Ctrl+Shift+E network monitor, Ctrl+Shift+S) are **not verified**; reserved combos
  are a documented list, not probed.
- Bulk completion is sequential requests (no batch endpoint exists); a slow connection completes one
  by one.
- Undo history lives in the open tab only (not persisted, not shared between devices).
- Data is loaded whole; only the drawing is staged.
