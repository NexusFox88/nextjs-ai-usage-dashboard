# AI usage dashboard for React

Which model caused Tuesday’s spike? Which customer owns the requests? Embed a React chart or a full iframe dashboard in Next.js. Pick a model and API key label, then export the requests behind the estimate. Switch workspaces and the server checks membership again.

[Watch the 12-second walkthrough](https://github.com/NexusFox88/nextjs-ai-usage-dashboard/raw/refs/heads/main/media/usage.mp4) · [Try a standalone chart](https://nexusfox88.github.io/FlashBoard/templates/ai-usage/) · [Compare tenant isolation patterns](https://nexusfox88.github.io/FlashBoard/learn/tenant-safe-react-dashboard/)

![Daily spend with a June 11 spike and a breakdown by model](media/usage.png)

## Vercel AI SDK usage tracking with PostgreSQL

Use the [FlashBoard telemetry package](https://www.npmjs.com/package/@flash_board/ai-sdk) on your server. A tool call followed by an answer makes two model steps. Each completed step is counted once without saving prompts, responses or tool arguments.

```sh
npm install @flash_board/ai-sdk ai@^7.1.23 pg
```

```js
import { streamText } from "ai";
import { createUsageTracker, usageTelemetry } from "@flash_board/ai-sdk";

const tracker = createUsageTracker({ storage: pool }); // Your PostgreSQL pool
await tracker.init(); // Create flashboard_usage once during setup

export function run({ model, prompt, workspaceId, requestId, onUnrecorded }) {
  return streamText({
    model, prompt,
    telemetry: usageTelemetry({ tracker, workspaceId, requestId, onUnrecorded }),
  });
}
```

- Authorize the workspace on the server. Assign one stable UUID per generation and consume the stream. Per-call integrations replace the global list. Include existing integrations explicitly if needed.
- Read `await tracker.rows(workspaceId)` for the authorized workspace. A duplicate delivery of step zero has the same `UUID:0` key. Do not add the generation total on top of the steps.
- Implement `onUnrecorded` to persist the workspace, step key and reason for reconciliation. An incomplete step has no confirmed count. A write can fail after committing. Check the saved row before retrying. A process exit before the callback requires a separate request reservation.

This standalone tracker stores counts in `flashboard_usage`. The demo below uses AI SDK 6 and a separate priced ledger. Run `npm run verify` in this repository to test both versions against PostgreSQL, including a [two-step tool call and a stream missing input usage](test/ai-sdk-7/telemetry.test.mts).

## Local inference

Track **Vercel AI SDK usage in Next.js and PostgreSQL** with a real model. This mode starts two empty workspaces. It uses the existing Better Auth session, the [FlashBoard usage adapter](https://www.npmjs.com/package/@flash_board/usage), and the same ledger as the embedded dashboard. You need Node 24, Docker Compose and Ollama running locally with `qwen3:4b-instruct` installed.

```sh
npm ci
npm run demo -- --model
```

Choose a temporary password at the prompt. Open [localhost](http://127.0.0.1:3200), sign in as `viewer@example.invalid`, and click **Run model**. Compare the input and output counts with the CSV. Switch to Paper Supply. The request stays in Studio North. Ctrl+C removes the disposable volume. Local model use has no provider charge. Compute costs are excluded.

The [Next.js route](app/api/inference/route.ts) checks the origin, session and membership, then reserves the request UUID per workspace before inference. An active or previously dispatched ID returns 409. The server consumes the stream, writes one final `totalUsage` and checks membership again before returning the answer. Missing counts never become zero. A failed or interrupted request can leave a reservation without a ledger row. Reconcile that ID before sending another request. PostgreSQL stores IDs and counts, without prompts or model responses. Keep this opt-in endpoint on loopback. It is disabled for Clerk and normal deployments.

For an automated browser check without Docker, set `DATABASE_URL` to a disposable local PostgreSQL server with database creation permission. With Ollama running, run:

```sh
npx playwright install chromium
npm run build
node test/inference.mjs --model
```

The test creates and removes a separate database. Omit `--model` for the deterministic streaming fixture and a concurrent duplicate test. For a standalone app without Next.js, try [Relay](https://github.com/NexusFox88/relay-ai-usage-dashboard).

### Did a failed request consume tokens?

A 502 can arrive after PostgreSQL commits usage. Before retrying, use an operator account with read access to the two tables. Set `DATABASE_URL` on the server, then run this with the original workspace and UUID.

```sh
node scripts/request-usage.mjs studio "$REQUEST_ID"
```

| Result | What to do |
| --- | --- |
| `recorded` | Reuse the saved counts. A final permission check can fail after recording. |
| `reserved` | Dispatch has not been marked yet. The original worker may still start. Wait. |
| `expired` | The five-minute reservation expired before dispatch. Retry manually with the same workspace, UUID and route. |
| `pending` | The dispatch marker (or a legacy reservation) is less than five minutes old. Check again later. |
| `unknown` | The grace period elapsed without counts. Keep the reservation and investigate. |
| `absent` | Check the workspace and UUID before drawing a conclusion. |

For an existing install, stop old writers, run `npm run setup` against the application database with demo seeding disabled, then restart. Existing rows keep their original IDs and remain protected against retries. A missing dispatch timestamp on a legacy row cannot prove a call never started.

The [reservation](lib/reservations.ts) saves the provider, model, key label and output token cap before dispatch. The label is a routing alias. Never store the API key. The attempt ID prevents an old worker from dispatching after a retry. A committed dispatch marker means the provider **may** have received the request, even if the process crashed before sending it. Keep that ID reserved through reconciliation and the replay window. This example never deletes it.

Five minutes is a local grace period. An absent row never establishes zero cost. If only an aggregate is available, keep unexplained usage unallocated by provider account, model and billing window. A request accepted before UTC midnight can finish the next day. The output cap bounds possible output tokens only. It cannot recover input tokens or establish an invoice amount. If each tenant needs a separate bill, use separate provider projects or credentials with independent usage reports. A shared account total cannot reliably assign an unknown request to a customer.

The [browser test](test/inference.mjs) exercises failures before dispatch, after dispatch and after saving usage against disposable PostgreSQL and a simulated stream. Run it without `--model` to inject the failures. [Discussion of the two failure modes](https://github.com/vercel/next.js/discussions/103994#discussioncomment-20869840).

## Try the dashboard on GitHub

Use a fresh copy of this template to see the dashboard and test a customer switch without installing Docker on your laptop. GitHub Actions runs the same checks as the local demo. No external database, model credentials or repository secrets are required.

1. [Create your own copy](https://github.com/NexusFox88/nextjs-ai-usage-dashboard/generate). Review the [workflow](.github/workflows/usage.yml) and use a repository where you can run GitHub Actions. Your account’s runner allowance applies.
2. In **your copy**, open **Actions → Verify AI usage dashboard → Run workflow**. Choose the default branch. A manual run creates the screenshots. Automatic push checks skip them.
3. On the run summary, compare the two workspace totals and the denied requests. Download **sample-dashboard** under **Artifacts** within three days for desktop and phone screenshots of the iframe and React chart. Both views use fictional requests and sample rates.

The checks run in your repository. No report is sent back to FlashBoard. For a clickable dashboard, [try the browser example](https://nexusfox88.github.io/FlashBoard/templates/ai-usage/#workshop) or start the full application below. Keep screenshot capture restricted to synthetic workspaces.

## Run it locally

Use Node 24, Bash, OpenSSL, curl and Docker Compose v2 on macOS or Linux. Start Docker, then run

```sh
git clone https://github.com/NexusFox88/nextjs-ai-usage-dashboard.git
cd nextjs-ai-usage-dashboard
npm ci --ignore-scripts
npm run demo
```

Choose a disposable password at the prompt. Sign in at <http://127.0.0.1:3200> as `viewer@example.invalid`. No paid model, provider account or outgoing email is required. The script starts a private PostgreSQL 17 database, Better Auth, Next.js and the public FlashBoard 0.8.1 image. It binds to loopback. Stop with Ctrl+C to remove the disposable services and data. If ports collide, set `PORT`, `BI_PORT` and `PG_PORT` before starting. Restart after an hour to renew the demo issuer.

1. Studio North has 126 requests, 58,905,000 tokens and $255.216 of estimated spend. June 11 exceeds twice the average of the preceding three recorded days.
2. Select **Atlas** and **chat**. Export 14 requests. The workspace budget and the embedded token chart stay scoped to all workspace traffic.
3. Switch to **Paper Supply**. The filters reset. The estimate becomes $127.608. Both workspaces deliberately reuse request IDs.

## Embed one React chart without an iframe

In **Paper Supply**, choose **Show single chart**. The three bars total 5,584,500 output tokens. Select **Atlas** with a click or Enter. Estimated spend drops from $127.61 to $66.91, and the requests list follows the selection. The bars still cover all requests in the workspace. Select Atlas again to clear the model, or use **Show table** to check each count without another query.

Open [the single chart view](http://127.0.0.1:3200/?view=chart) directly while the demo is running. Switch to **Studio North** and check for 11,169,000 output tokens. **Show dashboard** restores the iframe. Switching presentation preserves the model and key filters. Switching workspaces clears them.

| What you want to ship | What crosses the browser boundary |
| --- | --- |
| One chart next to your own controls | The [report route](app/api/report/route.ts) uses the current workspace’s viewer grant to [query the saved outputs chart](lib/embed.ts). The chart payload contains model names and token counts. The viewer token and iframe URL stay on the server. |
| The complete token dashboard | The same route returns a short-lived iframe URL. The iframe loads its own charts. |

Both modes also load the workspace’s request ledger for the cost cards and CSV. If your page only needs the chart, omit the ledger and workspace list from the response. Keep the membership checks and row policy. The URL selects a layout and grants no access.

The [React component](app/console.tsx) uses `ResultChart` from `@flash_board/react/chart`. Its `onSelect` updates the host’s model filter. The model changes the cost breakdown and CSV locally. To change the underlying query, edit the **outputs** chart in [provision.ts](scripts/provision.ts) and restart the disposable demo.

## Verify a change

```sh
npx playwright install chromium
npm run verify
```

This starts fresh services, runs an AI SDK completion with a deterministic test provider, checks concurrent delivery and conflicting retries, and drives Chromium at desktop and phone sizes. It removes a membership, retries a previously authorized iframe query and replays a signed-out cookie. The expected responses are 403 and 401. Use the disposable environment only.

**Try a regression.** In a throwaway branch, change the duplicate check in [ledger.ts](lib/ledger.ts) to accept every replay, even when the token count changes. The conflicting replay assertion should fail. Restore the comparison and rerun. The version on main is the working solution.

> Ask your coding agent to trace one Atlas request from the AI SDK callback to the CSV. Add a test for a retry with a different key label. Keep the first accepted counts, reject the conflicting retry and prove that a matching request ID in another workspace still succeeds.

## Connect your server

[recordStep](lib/ledger.ts) accepts the SDK's token counts on the server. For one model per request, call it from an awaited completion callback. For tools or model switches, record each step with its own stable occurrence ID and rate. Never record a total and its constituent steps together.

```ts
onFinish: async ({ totalUsage }) => {
  await recordStep(
    pool,
    verifiedWorkspace.id,
    {
      id: durableRequestId,
      day: acceptedAt.toISOString().slice(0, 10),
      model: "Atlas",
      keyLabel: "worker",
    },
    totalUsage,
  );
};
```

Use a non-secret label, never a key value. No prompt or completion is stored. The database enforces uniqueness per workspace. On retry the accepted event must match in full. A delivery failure still needs a durable retry in your host.

Replace the sample prices in [ledger.ts](lib/ledger.ts) before interpreting figures. They are USD per million input and output tokens. The current rate table reprices historical events. The estimate excludes cache discounts, tiers, special token classes, taxes and credits. Store effective-dated rates before using this pattern for invoices. The report fails above 5,000 rows per workspace. Aggregate on the server before scaling.

## Reconcile a workspace with Langfuse

Two workspaces can share the same request ID. Comparing one workspace to a total across both projects can make a correct ledger look wrong. Use one **dedicated Langfuse project per workspace** with matching prices, currency and request coverage.

**Try it without a cloud account.** In your copy of the repository, open **Actions → Reconcile usage with Langfuse → Run workflow**. The [integration test](test/langfuse-live.mjs) sends synthetic OpenTelemetry traces to a disposable self-hosted Langfuse v4 project. It compares a $0.15 UTC day to PostgreSQL, excludes a $0.40 observation exactly at midnight the next day, then adds one unmatched input token. The test requires the second comparison to fail by $0.000001. The runner uses Docker and your Actions allowance. The stack is removed after the test.

**Check your own ledger.** Set `DATABASE_URL`, `LANGFUSE_BASE_URL` (HTTPS origin), `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` in a private server environment. Use [Metrics v2](https://langfuse.com/docs/metrics/features/metrics-api) on Langfuse Cloud or self-hosted v4+. For June 1 through June 14 inclusive, run

```sh
node --experimental-strip-types scripts/reconcile.ts studio 2026-06-01 2026-06-15
```

The end day is exclusive. Langfuse can include observations at the cutoff, so the comparison groups by UTC day and drops the ending day. Use at most 999 days per run to leave room for that extra bucket. A match exits 0. A difference prints the local estimate, project cost and signed difference in USD to six-decimal precision and exits 1. Idle days inside a range are allowed. A window with no observations, a missing cost on an active day or a service error stops the comparison. Let ingestion finish before investigating a mismatch. Matching totals alone cannot prove that every request was recorded or that your provider invoice is correct.

## Use your own login

The demo is for local use. For a separate deployment, start with a dedicated empty PostgreSQL database. Set `DATABASE_URL` and `APP_ORIGIN` on the server. Keep `SEED_DEMO` unset. Inspect [schema.sql](scripts/schema.sql) before running `npm run setup`. Separate the migration role from runtime access. Use HTTPS and a private secret store.

- **Better Auth** uses `BETTER_AUTH_URL` and a random `BETTER_AUTH_SECRET` of at least 32 characters. Provision users in your host. Public registration is disabled. Map the authenticated user ID to a workspace in `membership`. The report route reloads memberships on every request.
- **Clerk Organizations** uses `AUTH_PROVIDER=clerk`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and server-only `CLERK_SECRET_KEY`. Set these before building and at runtime. Enable organizations and map each organization ID to one `workspace.clerk_org`. [The route](app/api/report/route.ts) checks live membership for the active organization. Check switching, removal and revocation with your own Clerk test instance before deployment. The default browser check covers Better Auth. [Test two Clerk organizations locally](#test-a-clerk-organization-switch) with a development instance. To embed with Clerk, configure the webhook below before serving traffic.
- **FlashBoard** is optional for the React cost view. With all three BI variables absent the report omits both token views. For embedding, grant a dedicated reader SELECT on `usage_event`, set `BI_URL`, `USAGE_READER_URL` and a bootstrap `ADMIN_TOKEN` only for `node --experimental-strip-types scripts/provision.ts /absolute/private/host.env`. Configure the host origin on your service. Load only the resulting BI variables in the application and rotate the scoped issuer before expiry. Build and run with `npm run build` and `npm start`.

## Remove access from an open Clerk dashboard

A customer leaves an organization while a chart is open on two devices. A membership check stops the next report from loading. The webhook also invalidates the viewer grants that those devices already hold.

1. Apply [the schema](scripts/schema.sql) with your migration role. For upgrades, run it again before deploying the new server to add the nullable `grant_id` column. Existing grants remain revocable. Give the app SELECT, INSERT, UPDATE and DELETE on `clerk_viewer`. The reporting database reader needs no access to this table.
2. In your Clerk instance, add the HTTPS endpoint `/api/webhooks/clerk` on your app origin. Subscribe to `organizationMembership.deleted`, `session.ended`, `session.revoked` and `session.removed`. Set `CLERK_WEBHOOK_SIGNING_SECRET` on the server from this endpoint's signing secret. It is distinct from the Clerk API key. A Clerk embed request without this setting returns 503.
3. Open the same organization from two logins, then switch one login to a second organization. Remove the user from the first organization. Check that the delivered webhook returned 204, retry the previous chart read and expect 403. The other organization should still work. End that login and retry its chart read too.

[The handler](app/api/webhooks/clerk/route.ts) uses [Clerk's signature verifier](https://clerk.com/docs/reference/backend/verify-webhook). It rejects invalid deliveries with 400. A failed revocation returns 503 and retains the lookup for retry. The lookup stores a hashed login reference, membership ID, random grant ID and expiry. Expired lookups are pruned on subsequent grants.

A new grant for the same login replaces its earlier workspace policy. If you switch organizations while a check is still running, the earlier check cannot revoke the new grant or return its own superseded viewer URL. A session revocation still applies to the whole login.

Delivery is asynchronous. Without a successful delivery, an existing iframe grant can last up to 120 seconds. Data already displayed or downloaded cannot be recalled. Better Auth revokes on session deletion and denied refresh. Connect any out-of-band Better Auth membership change to [revoke](lib/embed.ts) for the affected logins.

`npm run verify` signs local event fixtures, verifies them with the Clerk SDK and replays reads against the running FlashBoard service. It also checks expired and altered events, failed revocation followed by retry, duplicate delivery and a switch to another organization. These checks use synthetic memberships. Test delivery from your own Clerk instance before deploying.

The React meter, charts and viewer SDK come from [FlashBoard](https://github.com/NexusFox88/FlashBoard). This MIT example is maintained by the same project.

## Test a Clerk organization switch

Use this check to answer two questions. Did the embedded chart change to the new customer's total? Can the previous viewer still read its chart?

1. Run your trusted Next.js host and FlashBoard on loopback with the [Clerk configuration](#use-your-own-login) and [webhook settings](#remove-access-from-an-open-clerk-dashboard) above. Use a separate Clerk **development** instance with [Test mode](https://clerk.com/docs/guides/development/testing/test-emails-and-phones) on. The default `npm run demo` starts Better Auth.
2. Use one existing test user in two organizations. Map each organization to a different workspace. Give each workspace a different positive input token total. Use the **Input tokens** chart in the [sample board](scripts/provision.ts) and calculate the expected sums from your test records.
3. In a separate trusted terminal, load only `APP_ORIGIN`, `BI_URL`, `BI_BOARD`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` from your private development environment. Both origins must be local, with no trailing slash. Replace the organization IDs and totals in this example, in the order you want to visit them.

```sh
npx playwright install chromium
CLERK_TEST_EMAIL='viewer+clerk_test@example.com' \
CLERK_TEST_ORGS='{"org_Studio":47736000,"org_Paper":23868000}' \
npm run check:clerk
```

The [browser check](test/clerk.live.mjs) uses Clerk's Playwright helper with an existing `+clerk_test@example.com` identity. It reads each chart in Chromium, requires the first viewer to return 403 after the switch and signs out. It does not change memberships. To check automatic webhook delivery, follow the separate removal test above.
