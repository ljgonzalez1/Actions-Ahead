# v8 — account avatars (build.6)

## Scope

This release extends build.5. It implements `AP2_AVATAR_ALTA`, `AP2_AVATAR_AJUSTES`,
`AP2_AVATAR_REEMPLAZAR` and the common upload path used by `AP2_AVATAR_SUBIR`.
No Docker Swarm components or high-availability orchestration were introduced.

## Storage contract

- The sole authoritative reference is `users.avatar_key` (nullable); `avatar_revision` starts at 0.
- Migration `0004_account_avatars` adds the columns for existing deployments. Fresh v8 installs create them from `TABLES`.
- The account-request row is already a `users` row with `status = pending`. Approval updates its status in place; it therefore **retains its avatar reference** without copying an S3 object.
- A registration may supply `avatarData`, a canonical PNG/JPEG/WebP base64 data URL (optional). No separate unauthenticated upload endpoint or unclaimed upload token is issued.
- Both registration and profile updates re-encode verified image inputs as a **256 × 256 WebP at quality 95**, stripped of active contents/metadata. Input must be at most **2 MiB** and no more than **16,777,216 decoded pixels**. `sharp` applies orientation before cropping. Original images are not retained.
- Objects use `users/<account-uid>/avatars/<timestamp>-<sha256>-<random-uuid>.webp`, compatible with the existing S3 store. Only the server knows object keys.
- Read access is cookie/bearer protected: `/api/me/avatar` for the signed-in user and `/api/admin/users/:id/avatar` for administrators. Responses are `private, no-store`, with same-origin resource policy. Pending requests are visible only to the administrator.

## Safe replacement and concurrency (P0)

1. The browser submits the image with `X-Avatar-Revision` set to the revision last read from `/api/auth/me`.
2. Server validates the image and uploads a **new object**, independently of the previous reference.
3. Server performs a GET and checks the returned bytes against the normalized payload. Failure aborts before any database edit, and attempts to delete the uploaded object.
4. Inside a PostgreSQL transaction, the row is locked (`FOR UPDATE`), `avatar_revision` must still match, and the reference and next revision are updated atomically. A stale revision responds `409 avatar-conflict` without altering the active reference.
5. Only after commit does the server attempt to delete the previous object, **checking that no user row references it**. If cleanup fails, the new reference remains valid and the orphan sweep will retry.
6. Removing a photo follows the same locked, revision-checked transaction and safe deletion path, without creating a new object.

Concurrently submitted changes cannot both commit against the same revision. There is no public URL or object key accepted by the replacement endpoint. An abandoned or failed upload is eligible for orphan cleanup only when older than one hour and when the committed database has **no reference** to it. Missing or malformed LastModified values are treated as unknown age: they are not deleted on a guess.

## Pending request lifetime and rejection

A request pending for **more than 30 days** is expired by periodic maintenance, once per hour. The expiry selects and locks pending rows, skips locked ones, and deletes only those still pending; approval locks and re-checks the same row to prevent a race. After the transaction, the linked avatar is removed only if unreferenced. Administrator rejection uses the existing account deletion transaction and removes the user's entire S3 prefix afterward. Uncleaned objects of interrupted uploads are recovered by the hourly orphan sweep.

## User experience

- **Account request:** optional chooser, object-URL preview, remove/change, and retained form state if validation, upload or registration fails. The image is only uploaded on submit.
- **Settings → Personal details:** current image, chooser, preview, remove/restore, explicit confirmation, and controlled save. The prior persisted avatar remains intact if the update fails. A successful response updates the session only after the server commits the new reference.
- **Administration → Accounts:** pending and active users show their authorized avatar, if present. The administrator can still approve or reject via the existing workflow.
- Localization keys and error messages were added for all existing language files; no locales were removed.

## Verification

Automated additions:

- `scripts/test-avatar-native.mjs` — canonical data URLs, MIME restrictions, byte limits and revision validation, no installed npm dependencies needed.
- `api/test/avatars.test.ts` — PGlite/Fastify/MemoryStore integration tests for pending/approved/rejected/expired requests, normalization, private reads, revision conflicts, removal, storage failures and orphan collection. These tests require installed dependencies (`sharp`, `vitest`, etc.).

Recommended production verification, **not executed in this environment**:

```sh
npm ci
npm run typecheck
npm test
npm run coverage
npm run build
# Then verify on the actual deployment with PostgreSQL and its S3-compatible provider.
```

The local environment lacked a complete npm dependency installation. The native avatar tests, inherited native suites, syntax parse, and document checks are the verifications that can be claimed. End-to-end browser tests, PostgreSQL multi-connection concurrency and S3 failure injection are not certified by this archive.
