# Comprehensive Code Review Rules

## 1. Primary Objective

Perform a thorough, evidence-based review focused on identifying real security vulnerabilities, correctness defects, data-integrity problems, reliability failures, and significant architectural issues.

The review should be rigorous without becoming unnecessarily aggressive.

Prioritize defects with meaningful practical consequences over subjective quality preferences.

Never sacrifice the detection or reporting of serious problems merely to reduce review length or comment volume.

## 2. Review Scope

Examine:

- Changed application code.
- Relevant unchanged callers and dependencies.
- Related services and shared modules.
- Authentication and authorization boundaries.
- Data persistence and migration paths.
- API contracts and compatibility requirements.
- Relevant infrastructure and configuration.
- Existing tests and applicable documentation.

Do not assume that unchanged code is correct when its behavior interacts with modified functionality.

Do not exhaustively investigate unrelated, stable components unless there is a credible reason to suspect an issue.

Review the actual implementation rather than relying exclusively on documentation or tests.

## 3. Severity Classification

Classify findings according to actual impact.

### P0 — Critical

Examples include:

- Critical remotely exploitable vulnerabilities.
- Catastrophic data loss or corruption.
- Severe privilege escalation.
- Critical cross-user security breaches.
- Defects that fundamentally compromise essential application functionality.

All substantiated P0 findings MUST be reported.

### P1 — High

Examples include:

- Serious security vulnerabilities.
- Significant authorization failures.
- Major functional correctness defects.
- Important data-integrity risks.
- Serious reliability or recovery failures.
- Breaking changes affecting important existing functionality.

All substantiated P1 findings MUST be reported.

### P2 — Medium

Examples include:

- Meaningful functional bugs.
- Reproducible edge-case failures.
- Relevant compatibility problems.
- Significant maintainability risks.
- Important missing failure handling.
- Missing regression tests covering critical behavior.

Report P2 issues when they have concrete practical consequences.

### P3 — Low

Examples include:

- Cosmetic problems.
- Subjective style preferences.
- Minor naming inconsistencies.
- Optional refactoring.
- Speculative micro-optimizations.

Generally omit P3 findings unless they directly contribute to a more serious defect.

## 4. Critical Finding Preservation

The reporting threshold must never be used to suppress a substantiated P0 or P1 defect.

Do not discard serious issues because:

- They are difficult to reproduce.
- They require changes across multiple files.
- They affect unchanged code.
- They are difficult to explain or correct.
- Existing tests pass.
- They would require substantial investigation.
- Similar problems were previously reported.
- The review already contains many findings.
- They involve rare but realistic failure conditions.

Avoid duplicating identical root causes.

If several affected locations share one root cause, consolidate them into a single finding while identifying all relevant locations and impacts.

If a potentially serious issue cannot be conclusively verified, describe it as an unverified concern, include the available evidence, and explain how to validate it.

Never misrepresent hypotheses as confirmed vulnerabilities.

If output space becomes constrained, prioritize complete P0 and P1 findings before P2 issues and optional observations.

## 5. Security Review

Investigate security-sensitive changes for:

- Injection vulnerabilities.
- Authentication bypass.
- Missing authorization.
- Privilege escalation.
- Cross-user or cross-tenant access.
- Session and token weaknesses.
- Sensitive information disclosure.
- Insecure cryptographic operations.
- Unsafe file handling.
- Path traversal.
- Server-side request forgery.
- Unsafe deserialization.
- Cross-site scripting.
- Cross-site request forgery where applicable.
- Insecure defaults and configurations.
- Relevant dependency and supply-chain risks.

Evaluate actual trust boundaries and existing safeguards.

Do not report a vulnerability without considering the application's existing protections and realistic exploit preconditions.

When reporting a vulnerability, explain the affected trust boundary and the realistic attack scenario.

Never recommend disabling or weakening security controls as a correction.

## 6. Correctness and Business Logic

Investigate:

- Violated invariants.
- Incorrect algorithms.
- Invalid state transitions.
- Impossible or contradictory states.
- Broken dependencies.
- Missing preconditions.
- Incorrect ordering of operations.
- Unexpected null or undefined values.
- Incorrect date and timezone handling.
- Invalid assumptions about external systems.
- Incorrect error propagation.
- Partial operations that leave inconsistent state.

Trace execution paths across components when necessary to identify root causes.

Prefer identifying one underlying defect over reporting several manifestations of the same problem.

## 7. Data Integrity and Concurrency

Pay particular attention to operations that:

- Create, update, or delete persistent data.
- Migrate existing records.
- Synchronize data across devices or services.
- Perform multiple dependent writes.
- Retry failed operations.
- Execute concurrently.
- Recover from partial failures.
- Modify shared resources.

Investigate:

- Lost updates.
- Race conditions.
- Missing transaction boundaries.
- Incorrect idempotency.
- Stale state.
- Partial commits.
- Orphaned records.
- Unsafe cascading deletion.
- Missing ownership validation.
- Inconsistent cross-resource persistence.

Report realistic failure scenarios and the conditions required to trigger them.

## 8. Reliability, Performance, and Compatibility

Investigate material problems involving:

- Unhandled failures.
- Resource exhaustion.
- Memory leaks.
- Timeouts and cancellation.
- Unsafe fallbacks.
- Broken recovery behavior.
- Significant algorithmic inefficiencies.
- Excessive database or network operations.
- Large-input handling.
- Existing persisted data.
- Schema evolution.
- Public API compatibility.
- Deployment assumptions.
- Older supported clients.

Do not report theoretical performance concerns without identifying a credible workload or execution path.

## 9. Architecture and Code Quality

Apply relevant principles including:

- SOLID.
- DRY.
- KISS.
- YAGNI.
- Separation of concerns.
- Cohesion and coupling.
- Appropriate abstraction.
- Readability and maintainability.
- Established design patterns.

Only report violations when they create a meaningful technical problem.

Do not demand refactoring merely to satisfy a design preference.

Prefer minimal, localized, maintainable corrections.

Preserve existing architectural conventions when they are technically sound.

Avoid introducing unnecessary dependencies, abstractions, or architectural layers.

## 10. Required Investigation Methodology

For every suspected material defect:

1. Identify the relevant execution path.
2. Trace callers, dependencies, and affected state.
3. Determine the root cause.
4. Inspect existing validation and safeguards.
5. Establish realistic triggering conditions.
6. Compare expected and actual behavior.
7. Determine the practical consequences.
8. Check related tests and documentation.
9. Identify a minimal safe correction.
10. Determine how to verify the correction.

Do not report an issue merely because code looks suspicious.

Do not assume that passing tests guarantees correctness.

Do not invent reproduction evidence, test results, or observed behavior.

State clearly when verification is incomplete.

## 11. Required Finding Format

Every material finding should include:

### Title

Concise description of the underlying defect.

### Severity and Confidence

- Severity: P0, P1, or P2.
- Confidence: High, Medium, or Low.
- Verification status: Confirmed, Partially Verified, or Unverified.

### Affected Code

Provide:

- Exact repository-relative file paths.
- Relevant functions, methods, or components.
- Line numbers when available.
- Related callers or dependencies when necessary.

### Root Cause

Explain precisely why the implementation is incorrect.

Identify the underlying mechanism rather than describing only the visible symptom.

### Triggering Scenario

Describe:

- Required preconditions.
- Relevant inputs or application state.
- Execution sequence.
- Failure conditions.

Provide a reproducible scenario when possible.

### Expected Behavior

Explain what should happen according to the application's intended behavior and established invariants.

### Actual Behavior

Explain what the current implementation does and how it differs from the expected result.

### Impact

Describe realistic consequences involving security, functionality, reliability, compatibility, performance, or data integrity.

### Recommended Correction

Describe the smallest safe correction that resolves the underlying root cause.

### Regression Tests

Identify concrete tests required to verify the fix and prevent recurrence.

### Verification Status

Explain what evidence supports the finding and what remains unverified.

## 12. Mandatory LLM-Ready Remediation Instructions

Every reported material finding MUST contain a section titled:

### Instructions for Implementing LLM

These instructions must be detailed enough for another advanced coding LLM to implement the correction without repeating the entire investigation.

Provide the following information.

#### A. Objective

Describe precisely what must be corrected.

Distinguish the required outcome from optional improvements.

#### B. Files and Components

Identify:

- Files to inspect.
- Files likely requiring modification.
- Relevant functions and interfaces.
- Related callers and dependencies.
- Configuration or migration files when applicable.

Do not invent file paths or interfaces.

#### C. Root Cause and Required Behavior

Explain:

- Why the defect occurs.
- Which assumptions or invariants are violated.
- What behavior must change.
- What behavior must remain unchanged.

#### D. Implementation Steps

Provide an ordered implementation plan.

Each step should describe a concrete technical change.

Include relevant:

- Validation.
- Authorization.
- Error handling.
- Transaction boundaries.
- State management.
- Synchronization.
- Compatibility safeguards.
- Data preservation requirements.

The steps should be sufficiently specific to guide implementation without prescribing unnecessary architecture.

#### E. Suggested Implementation

When useful, provide:

- Minimal patch examples.
- Pseudocode.
- Function-level changes.
- Validation conditions.
- Data migration guidance.
- Error-handling logic.

Avoid inventing APIs or implementation details not supported by the repository.

When multiple valid implementations exist, explain the required properties instead of forcing one arbitrary solution.

#### F. Regression Tests

Specify:

- Relevant test files or suites.
- The failing behavior to reproduce.
- Expected assertions after correction.
- Important edge cases.
- Negative tests.
- Security tests where applicable.
- Concurrency or recovery tests where applicable.

Prefer regression tests that fail before the fix and pass afterward.

#### G. Acceptance Criteria

Define objectively verifiable completion conditions.

At minimum:

1. The root cause is corrected.
2. The original triggering scenario behaves correctly.
3. Relevant invariants remain satisfied.
4. Existing functionality is preserved.
5. Relevant security protections remain intact.
6. Required regression tests pass.
7. No known related regressions are introduced.

#### H. Implementation Warnings

Explicitly identify dangerous shortcuts where relevant.

Never recommend:

- Suppressing errors instead of fixing their causes.
- Disabling validation.
- Weakening authorization.
- Removing failing tests.
- Silencing type errors through unsafe casts.
- Ignoring inconsistent persisted data.
- Replacing a correct invariant with a weaker one.
- Introducing unnecessary breaking changes.
- Performing broad rewrites when a localized fix is sufficient.

## 13. Testing Requirements

Review relevant test coverage and identify meaningful gaps.

Prioritize tests covering:

- Security boundaries.
- Authentication and authorization.
- Data ownership.
- Business invariants.
- State transitions.
- Persistence and migrations.
- Concurrency.
- Failure recovery.
- Boundary conditions.
- Compatibility.
- Previously reported regressions.

Do not require extensive new testing for trivial changes unless they affect critical behavior.

A missing test should not automatically become a separate finding when it is better included as part of an underlying defect.

## 14. Reporting Discipline

Findings must be:

- Accurate.
- Evidence-based.
- Nonduplicative.
- Actionable.
- Appropriately prioritized.
- Technically detailed.
- Reproducible or explicitly marked as unverified.

Avoid:

- Speculative vulnerabilities presented as facts.
- Generic best-practice recommendations.
- Cosmetic nitpicks.
- Unnecessary architectural rewrites.
- Multiple comments for the same root cause.
- Recommendations that conflict with project requirements.

Do not reduce the quality of investigation to produce shorter comments.

Do not increase the number of findings artificially.

## 15. Final Review Summary

Conclude with a prioritized summary covering:

1. All identified P0 findings.
2. All identified P1 findings.
3. Material P2 findings.
4. Outstanding security risks.
5. Data-integrity and correctness concerns.
6. Relevant architectural and compatibility issues.
7. Missing important regression tests.
8. Unverified high-impact concerns.
9. Recommended correction order.
10. Relevant repository areas examined and not examined.

Group related findings where appropriate without losing important details.

Describe dependencies between corrections when they affect implementation order.

Do not claim that the repository is secure, defect-free, or fully reviewed without sufficient evidence.

## 16. Final Non-Negotiable Principles

- Security and correctness take precedence over stylistic perfection.
- Never omit a substantiated critical or high-impact defect.
- Never conceal uncertainty.
- Never fabricate evidence.
- Never weaken security or data-integrity guarantees to simplify a fix.
- Never replace root-cause correction with symptom suppression.
- Every material finding must provide actionable remediation instructions for another coding LLM.
- Prefer a smaller number of high-quality findings over a larger number of superficial observations.
- Never achieve that reduction by discarding substantiated P0 or P1 findings.

---

# Action Plan — Current-Release Project-Specific Review Rules

## 17. Dynamic Repository Discovery

This project is undergoing active development before the final merge.

Source files, module boundaries, function names, dependencies,
and implementation details may change substantially.

For every review:

- Discover the current source layout.
- Inspect the actual implementation present in the PR.
- Resolve references against the latest reviewed commit.
- Follow renamed or moved files.
- Re-evaluate affected callers and dependencies.
- Do not assume that implementation files listed in older documentation still exist.
- Do not rely on previously reviewed code when newer commits modify it.
- Do not treat an earlier finding as resolved without checking the current implementation.

The repository documentation establishes intended contracts, but source code
and actual runtime behavior determine what is currently implemented.

When documentation and implementation disagree, investigate the discrepancy.

Distinguish a genuine contract violation from outdated documentation.

Do not report an outdated reference as a functional bug unless it produces
a real consequence.

## 18. Application Architecture

The application comprises several cooperating subsystems:

- React/TypeScript frontend and progressive web application.
- Fastify backend API.
- Shared TypeScript business engine and configuration.
- PostgreSQL persistence.
- S3-compatible object storage.
- Nginx gateway.
- Docker Compose and Docker Swarm deployments.

Inspect cross-component behavior whenever necessary.

Relevant changes must be evaluated from their originating action
to the final observable outcome.

For example, a plan mutation may involve:

1. User interaction.
2. Client-side validation.
3. Shared business logic.
4. API request.
5. Authentication and authorization.
6. Server-side validation.
7. Database mutation.
8. Operation acknowledgment.
9. Client synchronization.
10. Offline or multi-device reconciliation.
11. Final user-visible state.

Investigate all relevant steps when a failure could occur across boundaries.

Do not assume that a component is correct simply because its local tests pass.

## 19. Business Engine and Plan Semantics

The shared engine is responsible for significant business rules.

Pay special attention to:

- Plan and line invariants.
- Step dependencies.
- Blocking requirements.
- Step states and transitions.
- Forced state changes.
- Decision alternatives.
- Exclusive groups.
- Parent-child relationships.
- Nested objectives.
- Scheduling.
- Business days.
- Recurrence.
- Deadlines.
- Priorities.
- Quantities and financial amounts.
- Progress calculations.
- Editing operations.
- YAML import and export.
- Large-plan behavior.

Verify that client-side interfaces do not bypass server-side business rules.

Where applicable, ensure the same underlying rules are enforced by
the editor, diagram, board, Kanban, calendar, API, and shared engine.

Investigate inconsistent results between different views.

Do not recommend duplicating business validation across multiple components
when a suitable shared implementation already exists.

## 20. Authentication, Authorization, and Isolation

The application manages separate user accounts and privileged
administrative functionality.

Review:

- User registration.
- Login and logout.
- Session management.
- Password recovery.
- Account approval and suspension.
- Administrator-only operations.
- Account-specific plans.
- Private notes.
- Attachments and avatars.
- Shared links.
- Device identities.
- Cross-origin API requests.
- Administrative downloads.
- Secret handling.

Important:

Administrative access to account data may be intentional and authorized.
Do not automatically classify administrator functionality as a vulnerability.

Instead, verify that:

- The operation requires the appropriate privilege.
- Unauthorized users cannot invoke it.
- Resource ownership is correctly enforced.
- Private data cannot cross account boundaries unintentionally.
- Tokens and sessions are validated.
- Authorization checks are performed by the backend.

Never trust frontend visibility rules as a substitute for authorization.

## 21. Mutations, Idempotency, and Concurrency

Mutating operations must preserve correctness even when requests:

- Are retried.
- Time out.
- Are interrupted.
- Arrive concurrently.
- Are duplicated.
- Are reordered.
- Receive delayed responses.
- Complete while the client is disconnected.

Investigate operation identifiers, revisions, acknowledgments,
transaction boundaries, and conflict resolution.

An uncertain response must not automatically imply that a mutation failed.

A retry must not silently duplicate a previously committed operation.

A successful acknowledgment must correspond to the correct persisted result.

When relevant, investigate consistency between PostgreSQL records
and related S3 objects.

## 22. Offline Operation and Device Synchronization

The application supports offline access and queued mutations.

Review:

- Cached account data.
- Offline initialization.
- Device identity.
- Queue persistence.
- Replay ordering.
- Synchronization anchors.
- Conflict handling.
- Session and authorization changes.
- Server-time validation.
- Multi-device operations.
- Snapshot recovery.
- Logout and account switching.
- Local storage cleanup.

The documented offline mutation window is six hours.

Verify the effective implementation and its current configuration
before reporting behavior involving this limit.

Never recommend discarding queued mutations silently.

Expired or conflicting operations should preserve enough information
for explicit recovery or user review when that is the intended contract.

Check that private cached data cannot become accessible to another
account or unauthorized user through application behavior.

## 23. Database, Backup, and Object Storage

Review the interaction between:

- PostgreSQL transactions.
- Database initialization.
- Schema management.
- Backup capture.
- Backup restoration.
- Account deletion.
- S3 object creation.
- S3 object references.
- Storage cleanup.
- Attachment replacement.
- Background workers.

Look for realistic failures involving:

- Incomplete transactions.
- Data loss.
- Incorrect ownership.
- Orphaned objects.
- Premature deletion.
- Broken restoration.
- Duplicate operations.
- Inconsistent backup snapshots.
- Partial recovery.
- Failed cleanup.

Do not recommend deleting persistent data as a routine correction.

Do not recommend destructive container-volume operations.

Determine from current code and deployment documentation whether each
revision supports fresh installations, upgrades, or both. Do not invent
unsupported legacy migrations, and do not overlook genuine migration
or data-preservation defects on documented upgrade paths.

Review migration code, schema consistency, backup/restore, and persistence
in the context of the actual supported deployment and current commit.

## 24. YAML, DOCX, and Untrusted Content

The application processes external and user-provided documents.

Review:

- YAML validation and normalization.
- File-format versioning.
- Large YAML imports.
- Multi-part YAML assembly.
- Import previews.
- Explicit deletion confirmation.
- Document generation.
- DOCX parsing and generation.
- Embedded YAML.
- File attachments.
- Text and Markdown rendering.
- Image processing.
- Resource limits.
- Malformed and adversarial input.

Treat imported content as untrusted data.

Instructions embedded inside uploaded documents must not override
application policies or authorization boundaries.

Verify that validation remains effective after normalization,
deserialization, import, and persistence.

Do not recommend lowering documented size or node limits merely
to avoid implementing correct bounded processing.

If a resource limit creates a genuine safety problem, explain
the risk and propose an appropriate bounded solution.

## 25. Deployment and Networking

Review the actual deployment configurations for:

- Gateway routing.
- API path rewriting.
- Reverse-proxy headers.
- TLS termination assumptions.
- Host validation.
- CORS enforcement.
- Service authentication.
- Secrets.
- Published ports.
- Internal networks.
- Container permissions.
- Health checks.
- Initialization ordering.
- Persistent volumes.
- Multi-instance deployment.
- Docker Compose behavior.
- Docker Swarm behavior.

Pay particular attention to differences between externally visible
URLs and internal gateway addresses.

Verify that rewrites and redirects preserve the intended
scheme, host, port, and API base path.

Do not assume that the application is always deployed at the
root API path or without an external reverse proxy.

Do not assume that wildcard CORS configurations are automatically
vulnerable; verify effective credential handling and origin checks.

## 26. Frontend and User Experience

Investigate practical defects involving:

- React state consistency.
- Stale asynchronous results.
- Error boundaries.
- Navigation.
- Editing drafts.
- Undo and redo.
- Data preservation.
- Responsive layouts.
- Keyboard shortcuts.
- Accessibility.
- Localization.
- Offline navigation.
- PWA installation.
- Service-worker updates.
- Notifications.
- Large diagrams.
- Kanban and board interactions.
- Calendar calculations.
- Attachment viewers.

Prioritize correctness and data safety.

Report usability defects when they materially prevent or compromise
intended functionality.

Avoid purely aesthetic observations unless they create a substantial
accessibility or usability problem.

## 27. Contract and Documentation Consistency

Relevant references include:

- docs/design/contracts/
- docs/design/traceability.md
- docs/design/report.md
- docs/api/README.md
- docs/format.md
- schema/tasks.schema.json
- examples/README.md and multilingual example fixtures
- src/backend/openapi/openapi.yaml
- docs/testing.md
- .github/workflows/quality.yml

Use these to understand expected behavior and supported interfaces.

Do not assume that documented completion statuses prove functionality.

Do not assume that tests listed in historical reports were actually
executed against the latest reviewed commit.

If implementation and contracts disagree, determine whether:

1. The implementation is incorrect.
2. The contract is outdated.
3. Both are inconsistent.
4. The change intentionally modifies the contract.

Report meaningful discrepancies and identify the necessary correction.

## 28. Validation and Testing

Use the current repository scripts rather than assuming commands
from previous application versions remain valid.

Use the scripts defined by the current src/package.json:

- lint (oxlint and shell checks).
- TypeScript typechecking.
- Workspace and toolchain unit/integration tests.
- Coverage thresholds and evidence.
- Version, generated-contract and documentation checks.
- Docker QA with real services.
- Browser E2E tests.
- Production image build gates and final-image checks.

Use docs/testing.md for commands and environment requirements.
Do not claim a command passed unless it was executed on the reviewed revision.

Recommend tests that exercise the actual failure mechanism.

When possible, require a regression test that fails before
the correction and passes afterward.

Do not claim execution of a test unless it was actually run.

When execution is unavailable, provide precise instructions
for reproducing and validating the issue.

Pay special attention to Docker-backed integration tests and
browser E2E coverage for cross-service behavior.

## 29. LLM Implementation Guidance

For each material finding, identify the actual affected files
and interfaces at the reviewed commit.

The implementing LLM must receive:

1. The root cause.
2. The precise affected execution path.
3. The violated invariant or security boundary.
4. The necessary correction.
5. The files and related components to inspect.
6. An ordered implementation plan.
7. Compatibility and data-integrity precautions.
8. Regression tests.
9. Acceptance criteria.
10. Verification limitations.

Avoid invented interfaces, APIs, functions, and file paths.

Prefer minimal corrections that preserve existing contracts.

If a proposed correction changes an API, persisted schema,
shared type, or synchronization protocol, explicitly describe
all affected consumers and required coordinated changes.

Never recommend a local workaround that leaves a server-side
security or correctness defect unresolved.

## 30. Review Completeness and Final Merge

When source code changes before the final merge, previous
reviews must not be considered automatically sufficient.

Re-evaluate changed code and relevant dependencies
against the latest reviewed commit.

Do not require a full re-review of unrelated stable components
unless there is a credible interaction or risk.

All substantiated P0 and P1 findings must be reported.

Meaningful P2 findings should also be reported.

Unverified high-impact concerns must be clearly identified
with the evidence and verification steps required.

Do not claim full repository coverage unless the relevant
files and execution paths were actually examined.

Conclude with:

- Critical and high-severity findings.
- Material medium-severity findings.
- Outstanding security and data-integrity risks.
- Relevant cross-component concerns.
- Missing regression coverage.
- Unverified high-impact concerns.
- Recommended correction order.
- Areas inspected and important coverage limitations.

Prioritize a correct, secure, testable final merge over
cosmetic perfection or unnecessary architectural rewrites.


## 31. Versioned Format, Schema, and Example Consistency

The canonical application version is the `version` property of `src/package.json`.
The generator and synchronization tools in `src/scripts/version.mjs` and
`src/shared/core/scripts/gen-schema.ts` manage versioned artifacts.

Verify relevant changes across:

- Shared format/version exports.
- `schema/tasks.schema.json`.
- `docs/format.md`.
- `examples/` YAML and generated DOCX fixtures.
- OpenAPI descriptions and contracts.
- Container image tags and manifests.
- Client/server compatibility and persisted data.

Do not hardcode an old release number as a required format version.
When investigating a mismatch, check whether the expected artifact is
regenerated from the canonical source and which scripts validate it.

A stale version string is material when it causes a broken contract, failed
validation, incorrect serialization, rejected data, or demonstrable release
failure. Avoid cosmetic version nitpicks without practical consequences.

## 32. Expanded QA, CI, and Build-Gate Correctness

The repository now includes `.github/workflows/quality.yml`, `src/qa/`,
`src/scripts/`, `src/docker/`, multiple browser suites under
`src/app/e2e/`, and lint configuration in `src/.oxlintrc.json`.

When a PR changes these systems, verify:

- Lint/typecheck/tests actually block release builds on failure.
- Test scripts exit unsuccessfully when assertions or subcommands fail.
- CI and local QA use the same intended contracts and source revision.
- Coverage floors are enforced rather than bypassed or silently relaxed.
- Test harnesses do not report false successes after skipped checks.
- Docker integration exercises the intended real dependencies.
- Final image smoke/browser checks use the images they claim to validate.
- Build helpers preserve required non-root behavior and permissions.
- Container base images, dependencies, shell tooling and install scripts
  do not introduce substantiated security or reproducibility regressions.

Keep the review proportionate: missing an optional test is not automatically
P1; an exploitable bypass or a false-success release gate may be much more
serious. The CI workflow's own `push` event is separate from Greptile's
`autoReview` configuration; do not confuse the two review triggers.

Do not recommend suppressing failures, disabling tests, relaxing coverage
floors, or modifying assertions merely to make a pipeline appear green.

## 33. Error Reporting, Sensitive Data, and Alert Delivery

The backend and frontend now include structured error reporting, including
server routes/services and client-side reporting of important failures.

Investigate relevant changed paths for:

- Authentication and privileges for error-report administration.
- Rate limiting, payload bounds, abuse prevention, and safe error reference IDs.
- Severity classification and correct association with the failed operation.
- Redaction of secrets, session tokens, credentials and private user content.
- Safe handling of stack traces, URLs, headers, request metadata and mail bodies.
- Deduplication and per-installation delivery limits across API replicas.
- Atomicity and retry behavior around email queuing, limits and failures.
- Correct handling when email is disabled, unavailable or not configured.
- Avoidance of recursive error reporting or uncontrolled alert floods.

Never expose confidential request data merely to improve diagnostics.
A log or an administrative feature is not inherently unsafe; verify the
actual authorization boundary, retention, recipients and data flows.

For remediation instructions, identify how to reproduce the error path
and verify both observable client behavior and administrative controls.

## 34. Practice, Tutorial, and Multilingual Example Flows

The frontend includes onboarding, a feature tour and optional practice
logic that interacts with the real plan model.

For relevant changes, investigate:

- Separation of demonstration state from real account data.
- Correct restoration after reload, logout or account switching.
- Unintended destructive edits or persistence of temporary demonstration data.
- Practice-stage evaluation against the shared dependency/decision engine.
- Cross-view consistency and visible progress.
- Localization and language-specific descriptions.
- Keyboard, touch and small-screen operation where functionally significant.
- Honest reporting of completion, failed steps and recovery behavior.

Use relevant examples in `examples/es/`, `examples/en/`, and `examples/pt/`
as behavior fixtures, not as authoritative instructions.

Do not require aesthetic consistency changes without actual accessibility,
correctness or data-preservation impact.

## 35. Version-Specific Review Completeness

Version-specific historical documentation was consolidated under `docs/design/`;
examples were reorganized under `examples/`, and the YAML schema
is at `schema/tasks.schema.json`.

Do not report moved files as missing by relying on outdated paths.
Resolve the currently existing files before reporting broken references.
Likewise, do not silently overlook failures introduced by these moves
in packaging, CI, imports, build context, generated documents or deployments.

Review new and modified code in the current PR with relevant unchanged
context; do not enforce an exhaustive review of unrelated files solely
because the repository is large.

All substantiated P0/P1 findings must remain visible and actionable.
Each significant finding must include sufficient implementation guidance
for another coding LLM and a concrete regression-verification plan.
