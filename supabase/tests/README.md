# Database acceptance checks

## Local policy suite

From the project root run `pnpm exec vitest run supabase/tests`. Each run creates an in-memory PostgreSQL database with the migrations, three fictional principals and an anonymous role. Setup provisions the identities and expires one invite. The application calls and direct-access probes run under restricted roles. Each authenticated operation sets a transaction-scoped subject claim. This exercises PostgreSQL row policies, permissions and transactions locally. It does not validate Supabase JWT issuance, hosted Realtime or parallel PostgreSQL connections. PGlite queues requests through one connection.

## Optional hosted check

Use a **disposable, authorized Supabase test project**. This check signs in as three existing users and writes fictional records. It leaves a space, messages, one link, membership and approval records, and an archived task with history. A failed run may leave partially created fixtures. The test never creates or deletes accounts or cloud resources. Delete the disposable project through its normal administrative process when finished.

1. Apply all SQL migrations in filename order to the test project. Create and confirm three separate fictional email/password accounts through Auth after applying the migrations. Confirm that each can sign in. The signup trigger creates each profile.
2. Set the following environment variables in a private test shell or CI secret store. Use the project's root HTTPS URL and a publishable key beginning with `sb_publishable_`. Keep these settings outside the app's browser environment and outside source control. The runner reads its process environment only.

| Variable | Value |
| --- | --- |
| `CG_HOSTED_URL` | Test project origin |
| `CG_HOSTED_PUBLISHABLE_KEY` | Test project's publishable key |
| `CG_ALEX_EMAIL`, `CG_ALEX_PASSWORD` | Space creator |
| `CG_SAM_EMAIL`, `CG_SAM_PASSWORD` | Invited member |
| `CG_MIRA_EMAIL`, `CG_MIRA_PASSWORD` | Outsider |

3. Run `node --import tsx supabase/tests/check-hosted.ts` from the project root with installed dependencies. The runner verifies distinct authenticated identities, scopes every request to that user's Supabase session, and attempts to sign out its sessions when finished. It never requires a service key or LLM credentials.
4. Check for three PASS lines and a successful exit. Auth, migration and connection errors abort the test. Only SQL access denials or explicit business-rule failures count as denied operations. Private tasks are deleted on cleanup when possible.

The hosted test covers actual JWT-based read and write restrictions, invitation replay, message and approval retries, owner-only decisions, stale updates, concurrent dual approval requests, audit integrity and membership revocation. Parallel HTTP requests exercise retry behavior but do not guarantee a particular scheduler interleaving. A synthetic extraction fixture is passed to the draft RPC so the checks are deterministic. Provider behavior and browser subscriptions require separate verification.

## Scope and limits

- Group members can submit evidence-linked drafts. The database checks membership, context bounds, exact evidence IDs, task versions and human consent. It cannot attest that a language model authored a member's suggestion or verify semantic truth. The UI identifies these suggestions as coming from chat and links back to the immutable messages.
- One account can start three reviews per space per rolling minute. The database retains only message IDs, task versions and usage counters for each review. The five-minute validity window is checked on every save. A later review cleans up expired rows.
- A space row lock serializes shared mutations. A separate task lock and expected version guard approvals and manual updates. These choices suit small groups. A larger deployment would need load testing.
- Removed members lose future reads. Existing downloads, screenshots or data already seen cannot be recalled. Archived shared work retains revisions. Removing a member blocks on open assignments, archives completed ones and revokes unused invitations.
