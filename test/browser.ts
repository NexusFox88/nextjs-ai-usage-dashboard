import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { db } from "../lib/db.ts";
const origin = process.env.BETTER_AUTH_URL!;
assert(
  ["localhost", "127.0.0.1"].includes(new URL(origin).hostname) &&
    ["localhost", "127.0.0.1"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    ) &&
    process.env.SEED_DEMO === "1" &&
    process.env.DEMO_PASSWORD,
);
const browser = await chromium.launch();
const pool = db();
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 1030 },
      baseURL: origin,
    });
    page.setDefaultTimeout(7000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.name));
    const r = () => page.request.get("/api/report?workspace=studio");
    assert.equal((await r()).status(), 401);
    const bi = process.env.BI_URL;
    const nextRead = () =>
      bi
        ? page.waitForRequest(
            (q) =>
              q.method() === "POST" &&
              q.url().startsWith(bi + "/") &&
              q.url().endsWith("/read"),
          )
        : undefined;
    const checkViewer = async (
      req: ReturnType<typeof nextRead>,
      expected: number,
    ) => {
      if (!req || !bi) return;
      const q = await req;
      const res = await fetch(q.url(), {
        method: "POST",
        headers: {
          origin: bi,
          authorization: q.headers().authorization,
          "content-type": "application/json",
        },
        body: q.postData(),
      });
      assert.equal(res.status, expected);
    };
    const first = nextRead();
    let reportPosts = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url() === origin + "/api/report")
        reportPosts++;
    });
    await page.goto("/");
    await page.getByLabel("Email").waitFor();
    assert.equal(reportPosts, 1, "one request for the initial mount");
    await page.getByLabel("Email").fill("viewer@example.invalid");
    await page.getByLabel("Password").fill(process.env.DEMO_PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
    const spend = page.getByTestId("spend");
    await spend.waitFor();
    assert.equal(reportPosts, 2, "one additional request after login");
    await checkViewer(first, 200);
    if (bi) {
      await page.locator("iframe").scrollIntoViewIfNeeded();
      await page
        .frameLocator("iframe")
        .getByText("47736000", { exact: true })
        .waitFor();
    }
    if (bi)
      await page
        .frameLocator("iframe")
        .getByText("Input tokens", { exact: true })
        .first()
        .waitFor();
    assert.equal(await spend.textContent(), "$255.22");
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    assert.equal(
      (await page.request.get("/api/report?workspace=unknown")).status(),
      403,
    );
    if (process.env.CAPTURE_DIR)
      await page.screenshot({
        path: process.env.CAPTURE_DIR + "/usage-" + width + ".png",
        fullPage: true,
      });
    await page.getByRole("button", { name: "Atlas" }).press("Enter");
    await page.getByLabel("API key label").selectOption("chat");
    await page.getByText("View data table").click();
    assert.equal(
      await page
        .getByRole("table", { name: "Daily cost" })
        .locator("tbody tr")
        .count(),
      14,
    );
    const file = page.waitForEvent("download");
    await page.getByText("Export CSV").click();
    const rows = (await readFile(await (await file).path(), "utf8")).split(
      "\r\n",
    );
    assert.equal(rows.length, 15);
    assert(rows.slice(1).every((row) => row.includes('"Atlas","chat"')));
    const second = nextRead();
    await page.getByLabel("Workspace").selectOption("paper");
    await page.getByText("$127.61", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("API key label").inputValue(), "All");
    await checkViewer(second, 200);
    if (bi)
      await page
        .frameLocator("iframe")
        .getByText("23868000", { exact: true })
        .waitFor();
    await checkViewer(first, 403);
    const cookie = (await page.context().cookies())
      .map((c) => c.name + "=" + c.value)
      .join("; ");
    const replay = async () =>
      fetch(origin + "/api/report?workspace=paper", { headers: { cookie } });
    assert.equal((await replay()).status, 200);
    const subject = (
      await pool.query('select id from "user" where email=$1', [
        "viewer@example.invalid",
      ])
    ).rows[0].id;
    try {
      await pool.query(
        "delete from membership where tenant='paper' and subject=$1",
        [subject],
      );
      assert.equal((await replay()).status, 403);
      await page.getByText("Refresh").click();
      await page.getByText("Access removed", { exact: false }).waitFor();
      assert.equal(await spend.count(), 0);
      await checkViewer(second, 403);
    } finally {
      await pool.query(
        "insert into membership(subject,tenant) values($1,'paper') on conflict do nothing",
        [subject],
      );
    }
    await page.getByText("Sign out").click();
    await page.getByLabel("Email").waitFor();
    assert.equal((await replay()).status, 401);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(
      width,
      "login, two totals, keyboard, CSV, membership revocation, session replay passed",
    );
  }
} finally {
  await browser.close();
  await pool.end();
}
