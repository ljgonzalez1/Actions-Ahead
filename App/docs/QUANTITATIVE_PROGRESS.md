# Quantitative progress: quotas, partial amounts and money (v8)

This document describes the five AP2 P1 features added to the shared engine, v8 YAML, PostgreSQL, HTTP API and task editor. They do not introduce Docker Swarm. The deployment continues to use Docker Compose.

## 1. Quotas: `n` successes among `m` opportunities

Add `quota` to a step. Each opportunity has a stable ID and a label; a second result for the same period and opportunity **replaces its previous result only in the current calculation**, while keeping the previous event in an append-only history. A correction requires a reason. A duplicate event ID is idempotent. An opportunity can be `success`, `failure` or `pending`. The evaluator exposes successes, failures, pending opportunities, remaining successes and mathematical impossibility (`successes + remaining opportunities < required`). Validate `1 <= required <= opportunities per period`.

```yaml
quota:
  required: 2
  time_zone: America/Santiago
  periods:
    - id: week_a
      start: '2026-09-05T00:00:00-04:00'
      end: '2026-09-07T00:00:00-03:00'
  opportunities:
    - { id: visit_1, label: Visita 1, period: week_a }
    - { id: visit_2, label: Visita 2, period: week_a }
    - { id: visit_3, label: Visita 3, period: week_a }
```

Period boundaries are **timezone-qualified instants** and use `[start, end)`; the end is excluded. Their explicit UTC offsets must agree with `time_zone` at each boundary; this avoids silently shifting a period during daylight-saving transitions. Periods must be sorted and nonoverlapping. To close a period, it must have ended. Closing records the aggregate result and revision, separately from the latest outcome for each opportunity. A later correction of a closed period must have a reason and appends a new aggregate revision. The UI exposes manual closing. Expiration also affects impossibility without changing an event's historical audit trail.

With no explicit periods the quota uses one effectively open-ended `default` period. This synthetic all-time interval is independent of the selected IANA timezone: only **user-declared** period boundaries require an explicit offset matching that zone. With multiple periods, each opportunity must name its period. The active period determines current completion; older periods remain visible and can be corrected, but an old success does not automatically complete a new period. Explicit recurring plan steps can have their own quotas.

## 2. Partial quantities

```yaml
partial:
  required: '10.5'
  unit: km
  decimals: 2
  thresholds: ['5.25', '8']
```

Each contribution is identified by a stable key. An add/update/remove operation records an event; edits and removals require a reason. Totals are sums of current contributions, not counts of all historical events. The evaluator reports acquired, missing (floored to zero), progress percent and each explicitly named threshold. A threshold does **not** mark the whole step as complete.

Structured dependencies in YAML can refer to partial/money thresholds:

```yaml
requires:
  all:
    - { step: DISTANCE, at_least: '5.25' }
    - { step: MEMBERSHIP, paid_at_least: '600' }
```

`any` can be used instead of `all`; thresholds can be combined in nested requirement objects. **Source state takes precedence over accumulated amounts**: an excluded, cancelled or failed source cannot satisfy `at_least` / `paid_at_least`, even if its history retains sufficient contributions or payments. Reopening a route restores eligibility without deleting historical entries. The textual expression syntax still supports its existing expressions; partial and money thresholds are expressed with **structured** YAML or the structured requirement editor, not by introducing new string tokens.

## 3. Shared exact monetary funds

Funds are declared at `plan.funds` and used by the specified steps. Use separate funds per currency. `available` is the fund's **original allocated capacity**; the UI reports remaining unallocated capacity after other tasks' reservations and confirmed payments.

```yaml
plan:
  title: Plan de viaje
  funds:
    - id: travel_clp
      currency: CLP
      available: '1000000'
      decimals: 0
      fx:
        from: USD
        rate: '950.125'
        date: '2026-11-10'
        rounding: half-up
```

`fx` records the source currency, exact rate, conversion date and rounding rule **when the fund's original amount was converted externally**. It does not perform implicit currency conversion on a reservation or payment. An exact `convertedUnits` utility is available to calculate a documented half-up conversion. A plan cannot spend across incompatible currencies.

```yaml
money:
  fund: travel_clp
  currency: CLP
  required: '750000'
  min: '0'
  max: '1200000'
  step: '1000'
```

The financial journal records four operations: **reserve**, **release**, **pay** and **refund**. Payments move an amount from reserved to paid; neither a reservation nor a proposed payment satisfies a dependency that requires a confirmed payment. A refund decreases paid and requires a reason. A release decreases reserved and requires a reason. Confirmed payments consume fund capacity just as reservations do, unless a refund occurs. All amounts use integer units via `BigInt`, not floating-point currency calculations.

The server checks every account's complete fund allocation **inside the account-scoped PostgreSQL transaction lock**, including competing API instances using the same database. It also checks existing allocations during plan changes, YAML imports and restores. This prevents negative allocations or double reservation. Money operations require explicit UI confirmation, online connectivity and a fresh server state. Offline money movements are rejected rather than queued. This model tracks committed accounting **as entered by the user**; it does not verify external banking transactions or automatically ingest exchange-rate feeds.

## 4. Controls

The task sheet has a coarse 0–1000 position slider linked bidirectionally to an exact decimal text field. Both honor min/max/step and keep values greater than `required` up to `max` intact. The slider does not restrict the precision of values entered in the text field. A confirmation dialog is shown before any monetary write. The sheet reports the exact required and missing amounts, reserved, paid and remaining unallocated balance; validation errors use visible accessible alerts. Partial quantities have an exact decimal entry field and individually identified contributions. 

## 5. State persistence and compatibility

`node_state.metrics` is a nullable JSON payload added by migration `0003_quantitative_progress`. The corresponding histories are included in YAML `state.metrics` export and import. The importer validates the journal against its current summary and rejects malformed histories, unknown funds and overallocated capacity. Old plans that do not declare metrics continue to work.

New positive quota successes, increased partial quantities, larger reservations and confirmed payments obey the same availability restrictions as regular completion (`blocked`, `locked`, `excluded`, `cancelled`, `failed` and future `not_before` prevent new forward progress). Exact totals are compared before and after an intent: valid reductions, corrections, refunds, historical quota closings and idempotent replays remain possible without bypassing authorization or financial confirmation rules. A previously completed step is not retrospectively undone merely because a new blocker activates, but new forward progress is still restricted.

API intents (`POST /api/state/intent`) are `quota.result`, `quota.close`, `partial.update`, `money.set`, `money.pay`, `money.refund`. They use the same `version` and `nodeId` contract as existing state changes. The amount fields are **strings**. For money requests set `confirm: true`; refunds require `reason`.

## 6. Test and deployment requirements

Run `npm ci`, `npm run typecheck`, `npm test`, `npm run coverage`, `npm run build`, `docker compose config --quiet` and finally execute cross-account and two-API-instance database tests. The core tests cover decimal precision, duplicated opportunity results, corrections, quota impossibility, IANA/DST boundaries (including implicit periods in several zones), blocked/future progress, retained amounts on closed routes, threshold restoration, payment/refund journals and tampered imports. The API integration tests use PGlite. Separate web tests verify slider precision and preservation above the target.

