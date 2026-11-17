# Diagram area · contracts for the other areas (this version)

What the diagram area offers to the rest of the app, and how to use it. Everything below lives in
`src/app/src/app/` (controllers, no React needed) unless stated. IDs of the spec are kept for
traceability.

## 1. Keyboard commands — `registerCommand` (REQ_SHORTCUTS_DEFINE / _IMPLEMENTAR / _CTRL)

`src/app/src/app/shortcuts.ts` is the single registry of keyboard commands. The dispatcher, the key
map shown while Ctrl is held (desktop only) and the shortcut settings are generated from it, so a
command registered here is runnable, listed in the help and rebindable at once.

```ts
import { registerCommand } from '../app/shortcuts.ts';

// e.g. the Kanban area (views)
const off = registerCommand({
  id: 'view.kanban',            // stable: bindings are stored by it
  group: 'views',               // 'views' | 'plan' | 'edit' | 'diagram' | 'general' (key map groups)
  label: () => t().areas.views.kanban,          // localized, read when shown
  where: () => t().areas.views.kanbanWhere,     // optional: where it works
  alternative: () => t().areas.views.kanbanAlt, // optional: the same without keyboard
  keys: ['Alt+Digit4', 'Alt+Numpad4'],       // defaults; «Mod» = Ctrl, ⌘ on Apple devices
  allowInText: false,           // default false: text fields keep their keys
  allowInModal: false,          // default false: dialogs/editors keep their keys
  desktopOnly: false,
  priority: 0,                  // higher wins when two commands share keys
  available: (ctx) => ({ ok: true }),        // or { ok: false, reason: '…' } (shown in the key map)
  run: (ctx) => setView('board'),            // return false: it did nothing, the browser keeps the key
});
// later: off();
```

Rules the dispatcher applies (do not re-implement them): repeat and IME composition never run a
command; `preventDefault` is called only when a command runs and the event is cancelable; a key a
component already handled (`defaultPrevented`) is left alone; letters match the printed key
(layout aware) and the physical one; digits on the top row and the numpad are the same command.
Key syntax: `[Mod+][Alt+][Shift+]<KeyboardEvent.code>`; invalid keys throw at registration.
`bindingProblems(id, chord)` / `bindingConflicts()` tell conflicts with other commands and with
combinations kept by the browser or the system (`reservedKind`).

The this version table (registered by `registerDefaultCommands` in `commands.ts`): Ctrl+Shift+E import YAML,
Alt+1/3/4 diagram/board/calendar (Alt+2, the Kanban, is registered by `views/board/commands.ts`), Ctrl+Shift+S settings, Ctrl+S save the active form, Shift+F10 and
the Menu key context menu, Escape close the active panel (fixed), Enter activate (fixed, done by the
element), Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) undo/redo, Alt+PageUp/PageDown tabs, Ctrl+Enter complete the
selected steps (registered by the diagram's selection bar).

### Ctrl+S — `registerSaveTarget`

Any form that Ctrl+S should save (the note being written, an event form of the calendar, an editor)
registers itself while it is open:

```ts
useEffect(
  () =>
    registerSaveTarget({
      save: () => submit(),                               // the form's own validation; it keeps the form on failure
      canSave: () => (busy ? { ok: false, reason: '…' } : { ok: true }),
      element: () => formRef.current,                      // the focused form wins over the others
    }),
  [busy],
);
```

A save that returns a promise is never started twice while it runs. `EditorShell` already registers
itself (every editor gets Ctrl+S); `QuickCreate` too. NotesSection keeps its own Ctrl+S handler on the
textarea (it calls `preventDefault`, so the registry leaves that key alone).

### Shift+F10 / Menu key — `registerContextMenuProvider`

`registerContextMenuProvider((target) => boolean)`: return true when you opened the menu of the
focused element `target`. The diagram registers one for stations, line heads and its background.

### Escape — `registerEscapeHandler` (`commands.ts`)

Escape closes the innermost thing: the selection of several steps (desktop), then the handlers
registered with `registerEscapeHandler(() => boolean)` (last first; return true when you closed
something), then the sheet of a step, then the open section. Dialogs (`Modal`) and menus handle
Escape themselves with their own confirmation policy; the registry does not run while one is open.

## 2. Navigation by uid — `navigate.ts` (REQ_NAVIGATE_ON_CREATE, REQ_GRAPH_NEIGHBORS)

```ts
import { navigateToUid, navigateToKey, navigateBack, locateStep, registerAncestorExpander } from '../app/navigate.ts';

const r = navigateToUid(stepUid, { sheet: true, zoom: true, from: 'next', keepView: false });
// r: { ok: true, id, tab, expanded } | { ok: false, reason: 'no-plan' | 'missing' | 'archived' | 'not-shared' }
```

It opens the tab that shows the step's line (the main tab when no tab does), expands its collapsed
line and its groups, switches to the diagram (unless `keepView`), centres and focuses the step (also
the keyboard focus) and opens its sheet. While the layout still moves (a line expanding, a tab
arriving, a big plan drawn in stages) the view follows the step for `NAVIGATION.followMs`. The place
left (tab, view, selection, section, camera) is kept: `navigateBack()` returns there; the diagram
shows a «back» button while there is a place to go back to (`useNavigationBack()`). A step that is
gone, archived or outside a shared link is explained with a notice (never a blank screen) and the
archive section opens for an archived line. `locateStep(state, uid)` answers the same without
changing anything.

Use it after creating a step (editor, wizard, calendar, search, menus) with the uid the server
returned: `navigateToUid(r.uidMap[proposed] ?? proposed)`.

Groups / sub-boxes (REQ_SUBGOAL_*): register how to open the containers of a step before it is
focused: `registerAncestorExpander((stepUid, plan) => openedUids)`.

## 3. Actions of a step — `views/diagram/nodeActions.ts` (REQ_MENU_NODE)

`nodeActions({ plan, ev, id, readOnly, highlight? })` lists the actions of a step for every menu
(right click, Shift+F10, long press, the ⋮ button of its sheet) with the same validations as the
sheet; a disabled action carries its reason in `hint`. Add actions of another area (cancel a step,
mark it «doing»…) with:

```ts
registerNodeAction(({ plan, ev, id, readOnly }) => (readOnly ? [] : [{ id: 'cancel', icon: 'cancel', label: '…', run: () => cancelStep(id) }]));
```

Also exported: `toggleWithUndo(id)` (check/uncheck through `runIntent`, with undo), `duplicateStep`,
`copyStepReference` (a `/?step=<uid>` link), `previewComplete` (what completing would unlock).

## 4. Selection of several steps — `selection.ts`

`multiSelection()`, `useMultiSelection()`, `toggleInSelection(id, seed)`, `setSelection`,
`clearMultiSelection()`; `previewBulkCompletion(...)` and `completeInOrder(ids, deps)` (one request per
step in the plan's order through `runIntent`, each re-checked before it is sent; the first
unconfirmed one stops the rest). Desktop only (Ctrl-click / ⌘-click).

## 5. Undo / redo — `undo.ts` (REQ_TOOLS)

`pushUndo({ label, steps, conflict, undo, redo, redoConflict })` after a change the server
confirmed. `conflict()` must return null only while the plan is still as the change left it (else a
reason): the entry is then refused instead of undoing someone else's later work.

## 6. Preferences of this device — `devicePrefsAdapter.ts`

`readDevicePref(key, parse, fallback)` / `writeDevicePref(key, value)`: shortcut bindings
(`shortcuts`) and the order of the lines (`laneOrder:<planUid>`) live here, in localStorage for now.
**Integration point (offline area):** call `setDevicePrefsBackend({ read, write, remove })` once
the per-device preferences of this version exist; nothing else changes for the callers.

## 7. Layout option — `columnOrder` (shared/core layout)

`layoutDiagram(plan, { …, columnOrder: ['LINE_KEY', …] })` draws the columns in that order (lines not
listed after them, in the plan's order). Keys, uids, progress and connections never change with it.

## 8. Insert a node on a connection — `@plan/core/edit` `insert.ts` (REQ_INSERT_NODE)

`planInsertOnEdge(doc, { edge: { from, to, kind, option, back?, implicit? }, line, step, uid? })`
returns `{ ok: true, ops, uid, key, field, before, after, transferred, replaced }` or `{ ok: false,
code: 'edge-not-insertable' | 'step-missing' | 'reference-missing' | 'title-empty' }`. The two
operations (create N, change B) are meant to be sent as one edit batch (`applyEdit` / `editRequest`):
the server applies them all or nothing. Pure helpers: `substituteAtom`, `substituteInReqDoc`,
`atomDoc`, `describeReqDoc`, `matchOfEdge`.

## 9. Measuring — `views/diagram/perf.ts`

`timed(name, fn, items?)` wraps a stage with `performance.mark/measure` («ap:diagram:layout»,
«ap:diagram:index», «ap:diagram:cull», «ap:render:<stage>», «ap:render:usable», «ap:render:total»);
`window.__apDiagramPerf()` lists the last durations in the console.
