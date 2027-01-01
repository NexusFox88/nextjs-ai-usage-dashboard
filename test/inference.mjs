import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { chromium } from "playwright";
import pg from "pg";
import { readFile } from "node:fs/promises";

const base = new URL(process.env.DATABASE_URL);
assert.ok(["127.0.0.1", "localhost"].includes(base.hostname));
const live = process.argv.includes("--model");
const name = "usage_check_" + randomBytes(8).toString("hex");
const admin = new pg.Client({ connectionString: base.href });
await admin.connect();
await admin.query("create database " + name);
base.pathname = "/" + name;
const sql = new pg.Client({ connectionString: base.href });
let child,
  browser,
  fixture,
  calls = 0;
try {
  await sql.connect();
  const port = Number(process.env.PORT || 3296);
  const origin = "http://127.0.0.1:" + port;
  const env = {
    ...process.env,
    AUTH_PROVIDER: "better-auth",
    BETTER_AUTH_URL: origin,
    APP_ORIGIN: origin,
    SEED_DEMO: "1",
    LOCAL_INFERENCE: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    DEMO_PASSWORD: randomBytes(20).toString("hex"),
    DATABASE_URL: base.href,
  };
  delete env.BI_BOARD;
  delete env.BI_URL;
  delete env.BI_ISSUER;
  let mode = "normal";
  if (!live) {
    fixture = createServer(async (req, res) => {
      calls++;
      let text = "";
      for await (const chunk of req) text += chunk;
      assert.equal(JSON.parse(text).stream_options.include_usage, true);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (data) =>
        res.write(
          "data: " +
            JSON.stringify({
              id: "example",
              created: 1,
              model: "qwen3:4b-instruct",
              ...data,
            }) +
            "\n\n",
        );
      send({
        choices: [
          { index: 0, delta: { content: "Tokyo" }, finish_reason: null },
        ],
      });
      send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      // Authorization has succeeded. Only the final membership lookup
      // should fail. This database is created and dropped by the test.
      if (mode === "membership-outage")
        await sql.query("alter table membership rename to membership_offline");
      if (mode !== "missing")
        send({
          choices: [],
          usage: { prompt_tokens: 18, completion_tokens: 9, total_tokens: 27 },
        });
      res.end("data: [DONE]\n\n");
    });
    fixture.listen(0, "127.0.0.1");
    await once(fixture, "listening");
    env.OLLAMA_PORT = String(fixture.address().port);
  }
  execFileSync("npm", ["run", "setup"], { env });
  const legacy = randomUUID();
  if (!live) {
    // Simulate the previous three-column schema, then migrate it twice.
    await sql.query(`alter table inference_request drop column attempt_id,
      drop column dispatched_at, drop column provider, drop column key_label,
      drop column model, drop column output_cap`);
    await sql.query(
      "insert into inference_request values ('studio',$1,now()-interval '1 day')",
      [legacy],
    );
    const schema = await readFile(
      new URL("../scripts/schema.sql", import.meta.url),
      "utf8",
    );
    await sql.query(schema);
    await sql.query(schema);
  }
  child = spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "start",
      "-H",
      "127.0.0.1",
      "-p",
      String(port),
    ],
    { env, stdio: "inherit" },
  );
  for (let n = 0; n < 100; ++n) {
    if (child.exitCode !== null) throw Error("App failed to start");
    try {
      if ((await fetch(origin + "/api/report")).status === 401) break;
    } catch {}
    await pause(150);
  }
  browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1380, height: 950 },
  });
  const api = (data, site = origin) =>
    page.request.post(origin + "/api/inference", {
      headers: { Origin: site },
      data,
    });
  const request = { workspace: "studio", id: randomUUID(), prompt: "test" };
  assert.equal((await api(request)).status(), 401);
  await page.goto(origin);
  await page.getByLabel("Email").fill("viewer@example.invalid");
  await page.getByLabel("Password").fill(env.DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  const workspace = page.getByLabel("Workspace", { exact: true });
  await workspace.waitFor();
  assert.equal(await workspace.inputValue(), "studio");
  assert.equal((await api(request, "https://example.invalid")).status(), 403);
  assert.equal(
    (await api({ ...request, workspace: "unassigned" })).status(),
    403,
  );
  const finished = page.waitForResponse(
    (r) => r.url() === origin + "/api/inference",
    { timeout: 100000 },
  );
  await page.getByRole("button", { name: "Run model" }).click();
  const res = await finished;
  assert.equal(res.status(), 200);
  const id = (await res.json()).id;
  const ledger = await sql.query("select * from usage_event");
  assert.equal(ledger.rows.length, 1);
  const row = ledger.rows[0];
  assert.equal(row.tenant, "studio");
  assert.equal(row.request_id, id);
  assert.ok(row.input > 0 && row.output > 0);
  await page
    .getByText(row.input + " in · " + row.output + " out", { exact: true })
    .waitFor();
  assert.equal((await api({ ...request, id })).status(), 409);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export CSV", exact: true }).click(),
  ]);
  let raw = "";
  for await (const bytes of await download.createReadStream()) raw += bytes;
  assert.ok(
    raw.includes(id) &&
      raw.includes('"' + row.input + '","' + row.output + '"'),
  );
  for (const width of [1380, 390]) {
    await page.setViewportSize({ width, height: 950 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (live && process.env.LOCAL_CAPTURE_DIR)
      await page.screenshot({
        path: process.env.LOCAL_CAPTURE_DIR + "/next-" + width + ".png",
        fullPage: true,
      });
  }
  await workspace.selectOption("paper");
  await page.getByText(/Paper Supply · No requests yet/).waitFor();
  assert.equal(
    await page.getByText(row.input + " in · " + row.output + " out").count(),
    0,
  );
  if (!live) {
    assert.equal(calls, 1);
    const lookup = (id, workspace = "studio") =>
      JSON.parse(
        execFileSync(
          process.execPath,
          ["scripts/request-usage.mjs", workspace, id],
          { env, encoding: "utf8" },
        ),
      );
    assert.equal(lookup(id).status, "recorded");
    assert.equal(lookup(id, "paper").status, "absent");
    mode = "missing";
    const concurrent = await Promise.all([api(request), api(request)]);
    assert.deepEqual(concurrent.map((r) => r.status()).sort(), [409, 502]);
    assert.equal(calls, 2);
    const pending = lookup(request.id);
    assert.equal(pending.status, "pending");
    assert.ok(pending.dispatched_at);
    assert.deepEqual(
      [pending.provider, pending.model, pending.key_label, pending.output_cap],
      ["ollama", "qwen3:4b-instruct", "local", 96],
    );
    await sql.query(
      "update inference_request set accepted_at=now()-interval '6 minutes', dispatched_at=now()-interval '6 minutes' where tenant=$1 and request_id=$2",
      [request.workspace, request.id],
    );
    assert.equal(lookup(request.id).status, "unknown");
    assert.equal(lookup(request.id).input, null);

    mode = "membership-outage";
    const postCommit = { ...request, id: randomUUID() };
    const failed = await api(postCommit);
    await sql.query("alter table membership_offline rename to membership");
    assert.equal(failed.status(), 502);
    assert.deepEqual(await failed.json(), {});
    assert.equal((await api(postCommit)).status(), 409);
    assert.equal(calls, 3);
    const saved = lookup(postCommit.id.toUpperCase());
    assert.equal(saved.status, "recorded");
    assert.deepEqual([saved.input, saved.output], [18, 9]);
    const unresolved = await sql.query(
      `select r.request_id from inference_request r
       where r.tenant=$1 and not exists
         (select 1 from usage_event u where u.tenant=r.tenant
          and u.request_id=r.request_id::text)`,
      [request.workspace],
    );
    assert.deepEqual(
      unresolved.rows.map((r) => r.request_id).sort(),
      [legacy, request.id].sort(),
    );
    // Interrupt dispatch after reserve commits but before any HTTP call.
    const interrupted = { ...request, id: randomUUID() };
    await sql.query(`
      create function block_dispatch() returns trigger language plpgsql as $$
        begin raise exception 'injected failure'; end $$;
      create trigger stop_dispatch before update of dispatched_at on inference_request
        for each row execute function block_dispatch()`);
    assert.equal((await api(interrupted)).status(), 502);
    await sql.query("drop trigger stop_dispatch on inference_request");
    const first = (
      await sql.query(
        "select * from inference_request where tenant='studio' and request_id=$1",
        [interrupted.id],
      )
    ).rows[0];
    assert.equal(first.dispatched_at, null);
    assert.equal(lookup(interrupted.id).status, "reserved");
    assert.equal((await api(interrupted)).status(), 409);
    assert.equal(calls, 3);
    await sql.query(
      "update inference_request set accepted_at=now()-interval '6 minutes' where tenant='studio' and request_id=$1",
      [interrupted.id],
    );
    assert.equal(lookup(interrupted.id).status, "expired");
    mode = "normal";
    const recovered = await Promise.all([api(interrupted), api(interrupted)]);
    assert.deepEqual(recovered.map((r) => r.status()).sort(), [200, 409]);
    assert.equal(calls, 4);
    assert.equal(lookup(interrupted.id).status, "recorded");

    // The same UUID in another workspace must never settle the missing usage.
    const other = {
      ...request,
      workspace: "paper",
      id: request.id.toUpperCase(),
    };
    assert.equal((await api(other)).status(), 200);
    assert.equal(lookup(request.id, "paper").status, "recorded");
    assert.equal(lookup(request.id).status, "unknown");
    assert.equal(lookup(request.id).input, null);
    assert.equal((await api(request)).status(), 409);
    assert.equal((await api(other)).status(), 409);
    assert.equal(calls, 5);

    assert.equal(lookup(legacy).status, "unknown");
    assert.equal(lookup(legacy).provider, null);
    assert.equal((await api({ ...request, id: legacy })).status(), 409);
    assert.equal(calls, 5);
    console.log(
      "PASS pre-dispatch recovery, concurrent replay, unknown usage, tenant isolation and legacy migration",
    );
  }
  await sql.query("delete from membership where tenant='studio'");
  assert.equal((await api({ ...request, id: randomUUID() })).status(), 403);
  assert.equal(
    (await page.request.get(origin + "/api/report?workspace=studio")).status(),
    403,
  );
  assert.equal(
    (await sql.query("select * from usage_event")).rows.length,
    live ? 1 : 4,
  );
  console.log(
    live ? "Ollama" : "HTTP fixture",
    row.model,
    row.input,
    row.output,
    "PASS login, final usage, CSV, replay, cross-tenant access and removal",
  );
} finally {
  await browser?.close();
  if (child && child.exitCode === null) {
    const done = once(child, "exit");
    child.kill("SIGTERM");
    await done;
  }
  fixture?.close();
  await sql.end();
  await admin.query("drop database " + name + " with (force)");
  await admin.end();
}
