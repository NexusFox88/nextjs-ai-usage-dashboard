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
      if (
        req.method() === "POST" &&
        req.url().split("?")[0] === origin + "/api/report"
      )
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
    if (bi && width === 1440) {
      const frame = page.frameLocator("iframe");
      await frame.locator("svg.fb-plot").waitFor();
      for (const w of [320, 360, 390, 640, 768, 900, 914, 915, 1024, 1440]) {
        await page.setViewportSize({ width: w, height: 1030 });
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
        const overflow = await frame.locator("body").evaluate(async () => {
          await document.fonts.ready;
          return document.documentElement.scrollHeight - innerHeight;
        });
        assert(
          overflow <= 1,
          "Initial dashboard needs " + overflow + " more pixels at " + w + "px",
        );
      }
      console.log("Both iframe charts fit at ten viewport widths");
    }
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
    let active = second;
    if (bi) {
      const single = page.getByRole("region", {
        name: "Output tokens by model",
      });
      const readChart = async (
        click: () => Promise<unknown>,
        total: number,
      ) => {
        const response = page.waitForResponse(
          (r) =>
            r.url().startsWith(origin + "/api/report?") &&
            new URL(r.url()).searchParams.get("view") === "chart",
        );
        await click();
        const res = await response;
        assert.equal(res.status(), 200);
        const data = await res.json();
        assert.deepEqual(Object.keys(data).sort(), [
          "chart",
          "current",
          "events",
          "options",
        ]);
        assert.deepEqual(Object.keys(data.chart).sort(), [
          "columns",
          "rowCount",
          "rows",
          "truncated",
        ]);
        assert.equal(data.chart.truncated, false);
        for (const row of data.chart.rows)
          assert.deepEqual(Object.keys(row).sort(), ["model", "tokens"]);
        assert.deepEqual(data.chart.columns, ["model", "tokens"]);
        const sums = new Map<string, number>();
        for (const row of data.events)
          sums.set(row.model, (sums.get(row.model) ?? 0) + row.output);
        assert.equal(
          [...sums.values()].reduce((a, b) => a + b, 0),
          total,
        );
        await single.locator("svg.fb-plot").waitFor();
        assert.equal(await page.locator("iframe").count(), 0);
        if (
          process.env.CAPTURE_DIR &&
          total === 5584500 &&
          (await spend.textContent()) === "$127.61"
        )
          await page.screenshot({
            path: process.env.CAPTURE_DIR + "/chart-" + width + ".png",
            fullPage: true,
          });
        const before = reportPosts;
        await single.getByRole("button", { name: "Show table" }).press("Enter");
        const values = await single
          .locator("tbody tr")
          .evaluateAll((rows) =>
            rows.map((row) =>
              Array.from(
                row.querySelectorAll("td"),
                (cell) => cell.textContent,
              ),
            ),
          );
        assert.equal(values.length, sums.size);
        for (const [model, count] of values)
          assert.equal(Number(count.replaceAll(",", "")), sums.get(model));
        await single.getByRole("button", { name: "Show chart" }).press("Space");
        assert.equal(reportPosts, before);
        assert(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      };
      await readChart(
        () => page.getByRole("button", { name: "Show single chart" }).click(),
        5584500,
      );
      await readChart(
        () => page.getByLabel("Workspace").selectOption("studio"),
        11169000,
      );
      await checkViewer(second, 403);
      assert.equal(await spend.textContent(), "$255.22");
      await readChart(
        () => page.getByLabel("Workspace").selectOption("paper"),
        5584500,
      );
      const before = reportPosts;
      await single.getByRole("button", { name: /Atlas/ }).press("Enter");
      assert.equal(await spend.textContent(), "$66.91");
      assert.equal(reportPosts, before);
      active = nextRead();
      await page.getByRole("button", { name: "Show dashboard" }).click();
      await page
        .frameLocator("iframe")
        .getByText("23868000", { exact: true })
        .waitFor();
      await checkViewer(active, 200);
      assert.equal(await spend.textContent(), "$66.91");
      await readChart(
        () => page.getByRole("button", { name: "Show single chart" }).click(),
        5584500,
      );
      assert.equal(await spend.textContent(), "$66.91");
      await single.getByRole("button", { name: /Atlas/ }).click();
      assert.equal(await spend.textContent(), "$127.61");
      await checkViewer(active, 200);
      console.log(
        width,
        "React chart and iframe, model sums, keyboard, scoped response and old grant passed",
      );
    }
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
      assert.equal(await page.locator(".fb-chart").count(), 0);
      if (bi) {
        const denied = await page.request.post(
          "/api/report?workspace=paper&view=chart",
          { headers: { origin } },
        );
        assert.equal(denied.status(), 403);
        assert.deepEqual(await denied.json(), {});
      }
      await checkViewer(active, 403);
    } finally {
      await pool.query(
        "insert into membership(subject,tenant) values($1,'paper') on conflict do nothing",
        [subject],
      );
    }
    if (bi) {
      const direct = page.waitForResponse(
        (res) => res.url() === origin + "/api/report?view=chart",
      );
      await page.goto("/?view=chart");
      const payload = await (await direct).json();
      assert(!("url" in payload) && !("token" in payload));
      assert.equal(payload.current.id, "studio");
      await page.locator("svg.fb-plot").waitFor();
      assert.equal(await page.locator("iframe").count(), 0);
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
