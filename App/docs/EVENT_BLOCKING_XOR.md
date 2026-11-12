# Directed event blockers and exclusive resources (format 8)

This document defines the blocking contract implemented in `shared/core/src/engine/blocking.ts`. Docker Compose is the only deployment mechanism; this feature neither uses nor requires Swarm or multihost HA. All application writes are serialized per account inside the existing PostgreSQL transaction and guarded by progress versions.

## Directed blockers

A controller can block multiple steps, lines, or both. **Targets always use persistent UIDs**, not mutable YAML keys. A line target covers its steps, excluding the controller itself so the source can always be completed, cancelled, or released. A completed target retains its confirmed history when a new source activates; blockers only prevent future actions.

```yaml
format: 8
plan:
  uid: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
  title: "Ejemplo de bloqueos"
lines:
  - uid: BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
    id: CTRL
    name: "Controladores"
    goal: EVENT
    steps:
      - uid: CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC
        id: EVENT
        title: "Usar el corredor compartido"
        blocks:
          targets:
            - line: BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB
          reason: "El corredor está ocupado"
          when: doing
        xor:
          group: corridor-main
          when: doing
```

The controller in this example affects its own line but never blocks itself. Other steps with `xor.group: corridor-main` cannot start while it occupies the resource.

`when: doing` (default) activates when the controller enters `phase: doing` and releases on completion, cancellation, or reset to pending. A future event that has not been started does not block. `when: window` requires `from` and `until` expressions; the source is active exactly on **[from, until)**. At `until` the resource is immediately free. Unresolved date references produce no timed occupation, rather than an invented date. A cancelled or completed controller does not continue to block.

Multiple independent sources accumulate on each target. Releasing one source does not release others. The UI shows the active source(s), their reason, release instant when defined, and a link to the controller.

## Exclusive groups

An `xor` rule assigns a step to a stable ASCII group (1–64 characters). Only one member may occupy a group while `doing`, or during its configured time window. Transitions through `/api/state/intent` are checked against the latest PostgreSQL state **inside the per-account write lock**. Concurrent requests cannot both claim the same group; an override is not an exception. A second claimant is rejected with a localized explanation. The group is freed on completion, cancellation or a valid change of status. Changes are observable through the existing progress feed.

For timed XOR, two statically overlapping group windows are a structural import error. If dynamic expressions or already-imported state nevertheless make simultaneous occupants possible, evaluation reports a conflict instead of silently selecting an arbitrary winner. Uploads, edits, and backup restoration refuse to persist a newly conflicting XOR state. The account transaction rolls back the entire operation.

## Schema, validation, and UI

The normalized YAML fields are `blocks: {targets, reason?, when?, from?, until?}` and `xor: {group, when?, from?, until?}`. Each target is exactly one of `{step: UID}` and `{line: UID}`; extra keys, invalid UIDs, unresolved references, self-targeting step rules, directed cycles, invalid intervals, and overlapping scheduled XOR leases are rejected. The advanced step editor contains a Blocks and exclusivity tab, with target selectors, explanation, activation controls, time range, and group selector. The same evaluation drives the diagram, board, Kanban, and calendar; the node details expose links to active controllers.

A group models exclusion **within one account's plan**. It is not a distributed lock across separate accounts, an external room-booking system, or a guarantee about physical resource availability outside Action Plan. PostgreSQL protects simultaneous writes within the account through the application's current write-lock mechanism. When deployed with multiple API containers using the same PostgreSQL database, all must use that mechanism.

## Tests and acceptance

Run `npm run typecheck`, `npm test -w shared/core -- blocking-xor.test.ts`, `npm test -w api -- blocking-xor.test.ts`, and `npm run test`. The regression suite covers step/line targets, own-line controller access, multiple concurrent sources, exact window boundaries, route history, invalid references/cycles, overlapping leases, simultaneous API claims, and rejected imports. For acceptance, additionally exercise device-to-device updates and real PostgreSQL transactions through two API processes. No tests performed without the dependencies and services may be represented as passing.
