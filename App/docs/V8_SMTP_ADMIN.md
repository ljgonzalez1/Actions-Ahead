# v8 — SMTP administrable, challenge verification, and administrative messages

## Operational setup

Set `SMTP_SETTINGS_KEY` to **32 cryptographically random bytes in hexadecimal** (`openssl rand -hex 32`).
Keep this same secret in **all API instances**, preserve it securely during restore, and restrict `.env` to the server owner (`chmod 600`). Without it, SMTP management returns a setup error; secrets cannot be decrypted after a lost key. Do not store the key in the database or repository.

Once the key is set, administrators can use **Administration → SMTP**. Configuration is stored in `app_settings` with an optimistic `version`. SMTP username and password are encrypted together using AES-256-GCM with random 96-bit IV, integrity tag, and AAD. Read responses return only `authentication` / `hasCredentials`, never the username or password. Blank credentials in a subsequent save keep the existing encrypted credentials; disabling authentication removes them. Each **changed** configuration increments `version`, invalidating challenges and previous verification. Saving an identical configuration without replacing credentials preserves the verified revision. The configured `from` address must be authorized by your SMTP provider.

Existing `SMTP_*` environment configuration remains a **legacy fallback only until the first administrator-managed configuration is saved**. After a managed configuration exists, it overrides environment credentials; managed settings must be both `enabled` and `verified` for ordinary account email. SMTP-based backup alerts retain their separate legacy verification/configuration path and are not migrated automatically by this panel.

## Workflow and safety

1. **Save:** validates host, port, TLS mode, sender and optional credentials; persists the new version unverified.
2. **Test:** sends an 8-digit challenge to the specified email using the saved SMTP settings, even when disabled/unverified. SMTP transport failures return generic errors, never credentials or provider messages. Challenges expire after 10 minutes.
3. **Verify:** compares a version-bound HMAC in constant time under a database row lock. Each wrong code consumes one of five attempts, persisted even when the request returns 422. A changed configuration cannot be verified with an old code. An SMTP configuration can be verified while disabled but cannot send user messages until enabled; changing `enabled` requires a new verification.
4. **Message:** choose an active user with a valid email; prepare subject and text, inspect recipient and the full message preview, then confirm. Sending requires a verified and enabled version. The server also checks that the chosen user still has the email address shown in the preview. The client supplies a stable idempotency key. The key, message digest, status and configuration version are persisted in `admin_mail_deliveries` before starting SMTP delivery. A repeated key returns the existing result and never re-sends. Delivery uses one SMTP attempt to avoid retrying a message that might have been accepted just before a broken connection. An unknown delivery result is explicitly indeterminate and must be checked outside the app before composing a new message with a different key.

The public login configuration and password-reset initiation also check the current verified state (including changes made through other API instances); an unverified managed transport cannot advertise or deliver reset mail. All management routes require an administrator session. No SMTP credential fields are returned, logged, or included in audit entries. Sending holds the SMTP settings row lock through the SMTP attempt so a concurrent settings change cannot silently re-authorize or replace an in-flight configuration. Errors are intentionally redacted. HTML message bodies escape text content.

## Deployment and verification

- Apply migration `0005_admin_smtp` via the existing migration service before running new API instances.
- The encryption key must be stable across containers and restarts. Configuration in the database alone is **not** enough to restore decryptability.
- Run `npm run typecheck`, `npm test`, `npm run build` and `npm run coverage`; execute `npm test -w api -- test/admin-smtp.test.ts` to isolate the additional verification / idempotency regression suite.
- For production, test against SMTP2Go or another authorized SMTP relay with a test mailbox and verify from-address authorization / SPF / DKIM independently. The tests use an isolated fake transport and send no internet emails.
- No Docker Swarm is required or introduced.
