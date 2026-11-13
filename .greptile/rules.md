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