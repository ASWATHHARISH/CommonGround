# CommonGround

A shared planner for small groups. Today brings together personal tasks and assigned work. Chats holds the conversation behind each decision. Spaces keeps shared tasks, members and resources together.

[Open the hosted demonstration](https://commonground-living-plans.vercel.app/)

For a quick walkthrough with the private reviewer access sheet, open **Spaces → Workshop plan → Finish backend → Revision history**. Follow each original message to trace the approved deadline change. For a live run, sign in to two separate browser profiles and open **Chats → Studio launch**. Use only fictional data. Changes persist between visits.

## Living Plans

1. In a space conversation, two people make specific commitments with dates.
2. A member chooses **Review commitments** and **Analyze recent messages**. A Supabase Edge Function sends bounded shared context to Groq. The service validates structured output against the permitted members, tasks, dates and message IDs.
3. Open the original message on a suggestion. An edit keeps the original proposal and conversation evidence separate from the human change.
4. Request confirmation. Only the responsible person can approve. A transfer requires both parties. A pending change leaves the task untouched.
5. Ask to move a deadline in chat and run the review again. The resulting revision points to the same task, records the approving person and links to the new message. Replaying dismissed evidence leaves the suggestion closed.

This repository contains the Week 1 demonstration build. Use fictional data only. The hosted demo uses verified reviewer identities supplied privately by the organizer. Email registration on that project is restricted by the built-in email service. Users who share a reviewer identity can see its work, including personal tasks.

## Run locally

Use Node 24 and pnpm 11.25. Run these commands from the project root.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the local address printed by the server. The loopback workspace uses PGlite and persists under the ignored .local directory. For an in-memory demonstration instead, set CG_DEMO_PASSWORD to a disposable password of at least eight characters in the process environment and run `pnpm demo`. The local demo contains fictional messages but no precomputed suggestions or approvals. Keep those servers on loopback.

To enable local AI, copy server/.env.example to server/.env.local and supply the provider key there. Keep that file private. Chat and planning continue to work when AI is unavailable.

## Hosted configuration

The hosted build uses React, TypeScript, Vite, Supabase Auth, PostgreSQL, Realtime and the analyze-commitments Edge Function. The function calls an OpenAI-compatible endpoint with strict structured output and application validation. The demo uses Groq with openai/gpt-oss-120b.

- Start with an empty Supabase project. Apply the five SQL files under supabase/migrations in filename order before creating accounts. Check row-level security and confirm that the public.sync_events table is in the Realtime publication.
- Deploy analyze-commitments with JWT verification enabled. Set LLM_API_KEY, LLM_BASE_URL and LLM_MODEL in the Supabase secret store. The function verifies the caller and performs database actions as that person.
- Set only VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in the frontend build. Use a public publishable key. Set the Supabase Auth site and redirect address to the exact production HTTPS origin. Keep email confirmation enabled.
- Configure Vercel for Node 24, the Vite preset, frozen pnpm installation, `pnpm run build:vercel` and dist output. The build rejects missing or malformed Supabase settings. The Vercel configuration restricts framing and browser connections.
- Never put private keys, database credentials, account files or invitation tokens in the client build, Git history or screenshots.

## Verification

```sh
pnpm lint
pnpm build
pnpm test
pnpm test:http
pnpm test:bundle
```

The normal tests use isolated databases and deterministic provider fixtures. The local browser suite runs with `pnpm e2e` after Playwright browser installation. The optional `pnpm test:live` makes real model calls against fictional data. See the [hosted access checks](supabase/tests/README.md) for a separate three-session test on a dedicated test project.

Review is manual and limited to three starts per member per space per rolling minute. Authenticated members can submit evidence-linked proposals. The database verifies scope, versions and consent. Human reviewers still need to read the evidence and confirm its meaning.
