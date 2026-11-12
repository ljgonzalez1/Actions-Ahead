# v8 — Nested subgoals and containers (AP2_SUBOBJ_*)

This document defines the **containment model** introduced in build.4. Containers are not dependencies, tasks, or replacement progress records. The previous quantitative goals, payment journals, account protections and task dependencies are unchanged.

## Canonical YAML and JSON

Each line may have an optional flat array `groups`. Each group has a permanent 64-character alphanumeric `uid`, human-readable `name`, optional `description`, optional `parent` containing another group UID in the **same line**, and optional integer `order` (0 or greater). Each step has optional `group` (containing group UID in its own line), and optional integer `order`. Omitting `group` or `parent` places a child at the root of its line.

Groups may nest to any depth supported by available memory and file limits; there is no fixed arbitrary depth cap. The flat representation keeps the on-disk structure stable and avoids recursively nested YAML/JSON objects.

```yaml
lines:
  - id: DOC
    name: Documentation
    goal: DOC_READY
    groups:
      - uid: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
        name: Phase one
        order: 1
      - uid: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
        name: Detailed tasks
        parent: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
        order: 1
    steps:
      - id: DOC_DRAFT
        title: Draft text
        group: bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
        order: 1
      - id: DOC_READY
        title: Publish
        requires: DOC_DRAFT
        group: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
        order: 2
```

The example above is an excerpt, not a complete stand-alone plan. For a complete file, add `format: 8` and `plan.title`.

## Invariants and progress

- A group UID is unique across group, task, line, tab and plan identities. A group never references itself or a descendant as its parent.
- Empty lines are permitted: `line.goal` is optional in the JSON schema and the runtime can infer a goal when appropriate. This matters when transferring all tasks from a line.
- A group parent and a step container are resolved **within the same line**. Cross-line moves must move the entire group subtree and its contained tasks together, or select an existing container in the destination for a single task.
- Sibling `order` values determine order in the hierarchy UI. A `group.reorder` edit specifies the **complete** direct-child permutation, including both groups and steps. The dependency graph remains sorted by its own execution constraints.
- Aggregated completion is **completed descendant tasks / all descendant tasks**, counted once each. Empty groups are `0/0`, `percent = null`, `complete = false`. This does not imply a task's quota/partial amount/money is satisfied: evaluation still owns the authoritative individual `done` state.
- A group contains no task runtime state. Task progress, attachments and external requirements remain indexed by their task UID, independently of the group and its line. No migration is necessary for stored task-progress rows.
- Invalid containers, cross-line references, UID conflicts and cycles are rejected before a plan edit/import is committed. No partial edit is applied on validation failure.

## Edit operation contract

All operations use the existing `POST /api/plan/edit` revision guard and backend validation. In one batch, creation UIDs can be proposed by the client.

| Operation | Behavior |
|---|---|
| `group.create` | Creates a new group under an optional parent UID in a line. |
| `group.update` | Changes allowed metadata without modifying UID or parent. |
| `group.move` | Reparents a subtree; moving to another line includes all contained tasks and groups, preserving all UIDs. A destination within the subtree is rejected. |
| `group.delete` | Promotes direct children to the former parent; no contained step or progress is removed. |
| `group.reorder` | Assigns sibling ordering after validating the complete UID permutation. |
| `step.move` | Existing operation extended with optional destination `group` and `order`, retaining the step UID. |
| `line.delete` with `steps: move` | Transfers the line's groups and steps together. |

Example reparenting:

```json
{
  "rev": 42,
  "ops": [{ "op": "group.move", "uid": "<GROUP_UID>", "line": "<DESTINATION_LINE_UID>", "parent": "<DESTINATION_GROUP_UID>" }]
}
```

The placeholders in the JSON example must be replaced by valid 64-character UIDs. The server is responsible for enforcing the revision and validating the entire resulting document.

## Editors and navigation

- The simple creation wizard can place a step in a chosen group or create a new subgroup and the new step in the same edit batch.
- The line editor has a **Groups** tab to add, rename, select, collapse/expand subtrees, reparent, move across lines, promote, and reorder child containers and steps. The advanced step editor exposes the same group management UI; a basic step location selector also supports direct reparenting.
- Moves display a preview naming the source, destination, and numbers of affected tasks/containers before confirmation. Descendant destinations are removed from the picker, and the backend rejects forged or invalid moves.
- The diagram renders group outlines and accessible expand/collapse toggles, displaying aggregate progress without altering the existing node graph or zoom state. The selected collapsed state is local to the browser and scoped to the plan UID.
- Opening a task from another view expands its ancestors automatically. The step detail sheet, board, Kanban, and calendar event list expose the container path. This applies on mobile too, with an enlarged touch target on group controls.
- When collapsed, descendant stations and their connecting tracks are hidden visually, but the dependency graph and persisted progress remain intact.

## Regression verification

Run from the application directory:

```sh
npm ci
npm run typecheck
npm run test:groups:runtime
npm run test:metrics:runtime
npm test
npm run coverage
npm run schema
```

The dependency-free native hierarchy suite covers UID preservation, empty groups, aggregate progress, cycle rejection, sibling ordering, promotion, cross-line moves, source-code validation, and a 5,000-level hierarchy. Vitest coverage extends these contracts to YAML import/export, HTTP edits, revisions, persisted progress, local tree presentation and localized labels. Native tests can run with Node.js 22 without installing Vitest, whereas all Vitest/browser/API integration tests still require their normal dependencies and an available runtime.

**Verification scope of this build:** the native hierarchy suite, previous native quantitative tests, documentation checks, TypeScript syntax parsing and the shared-core TypeScript check were run successfully. A complete `npm ci`, the full Vitest test suite, application build and live Docker/PostgreSQL/browser E2E tests could not be completed in the development environment. Do not treat this statement as a production-readiness certification.

The deployment remains Docker Compose on one host. This feature requires no container orchestrator or infrastructure migration.
