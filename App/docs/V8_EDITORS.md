# v8 — Guided and advanced editors (AP2_EDITOR_*)

The guided and advanced modes are **views of the same in-memory draft**, not separate forms or save implementations. New and existing tasks use `StepEditor`; new and existing lines use `LineEditor`; plan settings use `PlanEditor`. `EditorShell` switches the presentation mode and stage navigation without modifying the draft. The earlier `AddWizard` remains as a legacy source for existing tests, but is not used to create steps or lines in the application.

## Canonical draft and validation

- `web/src/views/editor/stepDraft.ts`: typed step draft (`Form`), document conversion (`toForm` / `toFields`), unsaved-input checks (`validateStepDraft`), field deltas (`patchOf`) and edit operation generation (`buildStepOperations`).
- The draft includes type, title, priority, line, group UID and new group/line metadata, labels, markdown, decision options (with UID/expiry/notes), requirements and reverse dependencies during creation, dates and offsets, durations, repeat rules, inputs, blocking, XOR, checklist, quota/partial/money configurations, contacts, tags, links and files waiting to be uploaded.
- Both modes call the same `useEditCheck` rule evaluation and ultimately the same `applyEdit` / `POST /api/plan/edit` path, which validates the complete plan on the server under its revision guard. A successful write is authoritative; changing a checkbox cannot bypass server validation.
- Unsaved and partially written entries, including malformed relative offsets, incomplete requirement rows, option names and dates, are retained in the draft and displayed as errors before saving. Invalid fields cannot silently disappear during serialization.
- New tasks may specify existing tasks that will depend on them. The atomic edit batch updates these tasks' requirements while preserving their previous expressions. Missing references are rejected rather than silently omitted.
- Changing the task type does not delete unused draft fields. The authoritative document serializes only fields permitted for the selected type; switching back before saving restores the draft's original values.
- New lines can be created with tabs in **the same transaction** (`lineTabs` on the edit endpoint), including when the new line is created together with its first task. This avoids partial success and duplicate line creation after a failed second request.
- Attachments chosen while creating a step remain in the browser draft; after the step is saved they are uploaded to the new step UID. Attachments are not included in the plan edit transaction and must be retried separately after upload failure.

## Guided / simple editor (default)

- The first available stage is selected on open. Fields are grouped into comprehensible sections (identity and placement, requirements, quantities, timing, decision options, checklists, blocks, details, attachments and extra rules).
- **Next** validates the current stage before proceeding; **Back** preserves all previous values. Tabs can also be revisited out of order; the complete validation is always enforced before saving.
- The final **Review** stage summarizes the intended change, shows error-bearing sections and is required for saving in guided mode. Incomplete drafts cannot be saved.
- The simple mode exposes every section, including advanced expressions, dates, nested groups, quantitative rules and decision options. The word “advanced” as a section name refers to advanced **fields**; it is not a different data model.
- Creation and editing share the same guided flow, including the UID-preserving group placement logic.

## Advanced editor

- With the mode checkbox enabled, all sections are directly accessible from the header and no guided review gate is imposed; validation is identical, and invalid edits still cannot be committed.
- Live errors, context, current section, selected entities and entered values remain intact when switching from either mode to the other, including during creation.

## Preference

- `web/src/app/editorMode.ts` uses `useSyncExternalStore` with `localStorage['action-plan:editor-mode:v1']`. Missing or invalid values select `simple`. This is a **device-local** preference and is not written into the account, plan, or YAML.
- Changing the checkbox in the editor or Settings updates the same store. A browser `storage` event synchronizes the value between tabs of the same origin. If local storage is denied, the choice works within the current page but cannot survive reload.
- Editor prompts use the application's selected locale. New editor-specific prompts are provided in Spanish, English and French; other configured locales currently fall back to English for those prompts (the rest of the app continues to use its existing translations).

## Tests and remaining verification

`npm run test:editor:runtime` exercises the real typed draft and core edit operations, guided stage transitions, the review gate and device-local preferences using Node's built-in test runner. New Vitest tests in `web/test/editor-draft.test.ts` cover shared draft, date/decision serialization, goal/containers, dependencies and mode equivalence. `npm test` includes all previous test packages and both new editor runtime suites.

The dependency-free tests do **not** replace end-to-end acceptance: verify the React interface using an installed frontend, switch modes mid-draft on small mobile screens, open/close modals with pending files and server errors, simulate cross-tab preference updates, create a line with tab memberships and deliberately fail an attachment upload. Run `npm ci`, `npm run typecheck`, `npm test`, `npm run coverage` and Docker/integration tests in a fully provisioned environment. These full tests have not been run for this build because the dependency registry was inaccessible in the analysis environment.

The existing Docker Compose deployment is preserved unchanged; no distributed orchestrator was introduced.
