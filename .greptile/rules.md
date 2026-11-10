# High-impact findings only (P0 / P1)

Review every relevant tracked source file in the repository as context, including unchanged code when it is necessary to trace an end-to-end vulnerability or a broken critical workflow. Do not limit the reasoning to individual diff hunks. The request is for a repository-wide assessment, but do not claim full coverage if the review engine cannot inspect all files. Clearly identify any coverage limitations.

**Report ONLY P0 (critical) and P1 (high-impact) findings.** Suppress P2/P3 issues, minor bugs, stylistic preferences, cosmetic defects, formatting, naming, ordinary refactoring suggestions, speculative concerns and low-impact performance improvements. Do not upgrade the severity of a minor issue simply to make it reportable.

Prioritize exploitable security weaknesses (authentication/authorization and multi-tenant isolation bypasses, sensitive-data exposure, injection, XSS, CSRF, SSRF, path traversal, insecure uploads, unsafe document processing, secrets, supply-chain and container misconfiguration), severe data loss or corruption, broken database migrations, concurrency/race conditions, offline-to-online sync conflicts, access-control and sharing/revocation errors, and deterministic runtime/type/syntax errors that block builds or essential functionality. Check cross-file data flow, API routes, backend, frontend, workers, database, storage/S3, Docker, deployment configuration, tests, and dependencies.

Only report a finding when there is concrete evidence of a reachable failure or materially significant risk. For each finding, include a precise file/line reference, conditions needed to trigger it, realistic impact, P0 or P1 severity, and an actionable minimal fix. Avoid duplicate comments for one root cause. If no P0/P1 findings are confirmed, explicitly say so rather than filling the review with minor issues.

This policy governs the severity of reported findings, not the breadth of files considered. Never treat a configuration-only PR diff as proof of complete repository audit coverage.
