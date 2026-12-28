// Opt-in only. Use a local test app and an existing Clerk development identity.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  clerk,
  clerkSetup,
  setupClerkTestingToken,
} from "@clerk/testing/playwright";

function loopback(value) {
  const u = new URL(value);
  assert(
    ["localhost", "127.0.0.1"].includes(u.hostname) &&
      u.origin === value &&
      ["http:", "https:"].includes(u.protocol),
  );
  return u.origin;
}

let step =
  "checking the local origins, development keys and two test organizations";
let browser;
try {
  const origin = loopback(process.env.APP_ORIGIN);
  const bi = loopback(process.env.BI_URL);
  const {
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: publishableKey,
    CLERK_SECRET_KEY: secretKey,
    CLERK_TEST_EMAIL: emailAddress,
  } = process.env;
  assert(
    process.env.BI_BOARD &&
      publishableKey?.startsWith("pk_test_") &&
      secretKey?.startsWith("sk_test_"),
  );
  assert(/^[a-z0-9._-]+\+clerk_test@example\.com$/i.test(emailAddress));
  const scopes = Object.entries(JSON.parse(process.env.CLERK_TEST_ORGS));
  assert(scopes.length === 2 && scopes[0][1] !== scopes[1][1]);
  for (const [id, count] of scopes)
    assert(
      /^org_[a-zA-Z0-9]+$/.test(id) && Number.isSafeInteger(count) && count > 0,
    );

  step = "starting Chromium and signing in with Clerk";
  await clerkSetup({ publishableKey, secretKey });
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);
  await setupClerkTestingToken({ page });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.Clerk?.loaded);
  assert(new URL(page.url()).origin === origin);
  assert(
    await page.evaluate(
      (pk) => window.Clerk.publishableKey === pk,
      publishableKey,
    ),
  );
  await clerk.signIn({ page, emailAddress });
  try {
    await page.waitForFunction(() => window.Clerk?.user);
    let first;
    for (const [index, [id, count]] of scopes.entries()) {
      step = "checking organization " + (index + 1);
      await page.evaluate((org) => {
        if (window.Clerk.organization?.id !== org)
          void window.Clerk.setActive({ organization: org });
      }, id);
      await page.waitForFunction(
        (org) => window.Clerk.organization?.id === org,
        id,
      );
      const frame = page.locator('main iframe[title="Workspace tokens"]');
      await frame
        .contentFrame()
        .getByText(String(count), { exact: true })
        .waitFor();
      const url = new URL(await frame.getAttribute("src"));
      assert(url.origin === bi);
      const grant = new URLSearchParams(url.hash.slice(1)).get("token");
      assert(grant);
      const read = async () =>
        (
          await fetch(
            bi +
              "/api/dashboards/" +
              encodeURIComponent(process.env.BI_BOARD) +
              "/read",
            {
              method: "POST",
              redirect: "error",
              signal: AbortSignal.timeout(8000),
              headers: { origin: bi, authorization: "Bearer " + grant },
            },
          )
        ).status;
      assert.equal(await read(), 200);
      if (!first) first = read;
      else {
        step = "checking that the previous viewer lost access";
        assert.equal(await first(), 403);
      }
    }
  } finally {
    await clerk.signOut({ page });
  }
  console.log(
    "Clerk login, two workspace totals, previous viewer denial and sign-out passed.",
  );
} catch {
  // Browser diagnostics can include a viewer URL. Never print those URLs or headers.
  console.error(
    "Clerk check failed while " +
      step +
      ". See the local test setup in README.md.",
  );
  process.exitCode = 1;
} finally {
  await browser?.close();
}
