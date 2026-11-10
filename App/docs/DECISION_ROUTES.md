# Decision routes: single/multiple selection and reversible exclusions (format 8)

Implemented contracts: `AP2_DEC_RUTAS_MODELO`, `AP2_DEC_RUTAS_UI`, `AP2_DEC_DESCARTAR_MODELO`, `AP2_DEC_DESCARTAR_UI`.

## Data and identity

`selection: single` (default, including older decision documents) accepts one selected option. `selection: multiple` accepts multiple simultaneously selected options. Every option has a stable 64-character alphanumeric `uid`; the UI assigns a UID when creating an option and retains it on rename. Old YAML string options are still accepted and receive a deterministic UID derived from the decision UID and the original label. When changing labels in YAML, preserve the explicit UID to retain the option's state.

State is stored per decision node in PostgreSQL, with `choices` and `discarded` arrays of option UIDs. For YAML, these arrays contain **option labels**, because the YAML reference language uses labels. The old `state.choice` remains supported for single-route decisions. The exporter maps the stable internal UIDs back to labels and includes discards even when no route is selected. Selecting a route does not implicitly discard any other route of a multiple-choice decision.

```yaml
format: 8
plan:
  title: Decisiones de transporte
  start: '2026-11-10'
lines:
  - id: TR
    name: Transporte
    goal: FIN
    steps:
      - id: ELEGIR
        type: decision
        title: Elegir medios de transporte
        selection: multiple
        options:
          - name: Bus
          - name: Tren
          - name: Avión
        state:
          choices: [Bus, Tren]
          discarded: [Avión]
      - { id: BUS, title: Reservar bus, requires: 'ELEGIR=Bus' }
      - { id: TREN, title: Reservar tren, requires: 'ELEGIR=Tren' }
      - { id: FIN, type: milestone, title: Reservas listas, requires: 'BUS and TREN' }
```

For each dependent requirement `DECISION=Option`, *only* that option being selected satisfies the requirement. Discarding an option makes its branch unavailable but keeps all previously saved progress and history. Restoring makes the branch eligible for evaluation again without selecting it. In a multi-route decision, unselected options stay pending even when other options have been selected; a single-route decision keeps its original exclusive semantics.

## User workflows

The decision detail uses accessible radio-style controls for a single route and checkbox-style controls for multiple routes. Each option has a **Discard/Restore** action. Discarding requires confirmation with an explanation and previews immediate dependent steps. Switching the selected route of a single-choice decision also requires confirmation. The wizard and advanced editor can set the cardinality; the advanced editor warns before a downgrade that would remove additional selections.

The API accepts `choose`, `discard`, and `restore` intents with the same `nodeId` and optimistic node `version` contract as existing progress operations. It rejects a repeated stale version. It never accepts discarding an already selected route without first deselecting it, and the first selection's completion timestamp is kept when other routes are added. Option state is projected by the shared evaluation engine, so diagram edges, Kanban and calendar use the same route availability.

Reducing cardinality from multiple to single is rejected if two or more routes are saved, unless the incoming file explicitly resolves them to at most one choice. This is checked in the preview and again under the account's write lock at apply. Existing options must retain their UIDs to keep progress after renames.

## Migration and validation

`0002_decision_paths` adds nullable `node_state.choices` and `node_state.discarded` columns. The original `choice` column remains for compatibility with single-choice decisions. Both old records and new multi-route states can be read; fresh installations get the columns from the initial schema. All changes remain in ordinary account transactions and update the operation/change log.

Tests added:
- `shared/core/test/decision-routes.test.ts`: AND/OR dependencies, simultaneous selections, independent discards and restores, single-choice compatibility, UID-stable rename, invalid declared state and YAML round-trip.
- `api/test/decision-routes.test.ts`: real Fastify routes with a disposable PGlite database, persisted selections, optimistic revisions, refusal to discard selected options, and safe cardinality changes through YAML preview/apply.
- `web/test/decision-labels.test.ts`: control copy in all supported locales.

These tests must be executed with `npm run typecheck && npm run test`. Acceptance in installed mobile/desktop browsers and real PostgreSQL remains a separate step; the supplied source archive does not prove those tests passed. Docker Compose remains the supported deployment. **Docker Swarm and multihost HA are not included.**
