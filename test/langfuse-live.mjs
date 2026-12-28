// Only for the private loopback stack started by langfuse-live.sh.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:https";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { Pool } from "pg";
import { record } from "../lib/ledger.ts";
import { projectCost } from "../lib/langfuse.ts";

const {
  LF_HTTP,
  DATABASE_URL,
  LANGFUSE_INIT_PROJECT_PUBLIC_KEY: pk,
  LANGFUSE_INIT_PROJECT_SECRET_KEY: sk,
} = process.env;
assert.match(LF_HTTP, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.ok(
  /^postgresql:\/\/postgres:[0-9a-f]+@127\.0\.0\.1:\d+\/ledger$/.test(
    DATABASE_URL,
  ),
);
const pool = new Pool({ connectionString: DATABASE_URL });
const dir = process.argv[2];
// Terminate test TLS on loopback and forward only Metrics reads to Langfuse.
let logged = false;
const tls = createServer(
  { key: readFileSync(dir + "/key"), cert: readFileSync(dir + "/cert") },
  async (req, res) => {
    try {
      assert(req.url.startsWith("/api/public/v2/metrics?"));
      const response = await fetch(LF_HTTP + req.url, {
        headers: { authorization: req.headers.authorization },
        redirect: "error",
        signal: AbortSignal.timeout(9000),
      });
      const text = await response.text();
      if (!logged && response.ok) {
        const { data } = JSON.parse(text);
        if (data?.some((row) => row.count_count > 0)) {
          logged = true;
          console.log(
            "Synthetic UTC observations",
            data.map(({ time_dimension, sum_totalCost, count_count }) => [
              time_dimension,
              sum_totalCost,
              count_count,
            ]),
          );
        }
      }
      res.writeHead(response.status).end(text);
    } catch {
      res.writeHead(502).end();
    }
  },
);
await new Promise((resolve) => tls.listen(0, "127.0.0.1", resolve));
const origin = "https://127.0.0.1:" + tls.address().port;
const day = 86400000;
const end = Math.floor(Date.now() / day) * day;
const date = (ms) => new Date(ms).toISOString().slice(0, 10);
const first = date(end - day);
const last = date(end);
function span(ms, cost) {
  return {
    traceId: randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
    name: "usage",
    kind: 1,
    startTimeUnixNano: String(BigInt(ms) * 1000000n),
    endTimeUnixNano: String(BigInt(ms + 10) * 1000000n),
    attributes: Object.entries({
      "langfuse.observation.type": "generation",
      "langfuse.observation.model.name": "Swift",
      "langfuse.observation.cost_details": JSON.stringify({
        input: cost,
        total: cost,
      }),
    }).map(([key, stringValue]) => ({ key, value: { stringValue } })),
  };
}
async function compare(delta) {
  let output;
  try {
    output = await promisify(execFile)(
      process.execPath,
      ["scripts/reconcile.ts", "north", first, last],
      {
        env: {
          NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
          DATABASE_URL,
          LANGFUSE_BASE_URL: origin,
          LANGFUSE_PUBLIC_KEY: pk,
          LANGFUSE_SECRET_KEY: sk,
        },
        timeout: 20000,
      },
    );
    assert.equal(delta, 0);
  } catch (error) {
    if (!delta || error.code !== 1 || !error.stdout) throw error;
    output = error;
  }
  const totals = JSON.parse(output.stdout);
  assert.equal(totals.difference, delta);
  assert.equal(Number(totals.remote.toFixed(6)), 0.15);
  console.log("UTC reconciliation", totals);
}
try {
  await pool.query(
    "insert into workspace(id,title,budget) values ('north','A',100),('south','B',100)",
  );
  const row = {
    id: "same",
    day: first,
    keyLabel: "chat",
    input: 150000,
    output: 0,
    model: "Swift",
  };
  assert.equal(await record(pool, "north", row), "created");
  assert.equal(await record(pool, "north", row), "duplicate");
  await record(pool, "south", { ...row, input: 900000 });
  await record(pool, "north", { ...row, id: "outside", day: last });
  const spans = [span(end - day, 0.1), span(end - 1, 0.05), span(end, 0.4)];
  const sent = await fetch(LF_HTTP + "/api/public/otel/v1/traces", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: "Basic " + Buffer.from(pk + ":" + sk).toString("base64"),
      "Content-Type": "application/json",
      "x-langfuse-ingestion-version": "4",
    },
    body: JSON.stringify({
      resourceSpans: [
        {
          resource: { attributes: [] },
          scopeSpans: [{ scope: { name: "usage" }, spans }],
        },
      ],
    }),
  });
  assert.equal(sent.ok, true, "OTLP returned " + sent.status);
  const total = (start, stop) =>
    projectCost(origin, pk, sk, new Date(start), new Date(stop));
  // Wait for all three spans, including the one exactly at the cutoff.
  let observed;
  for (let i = 0; i < 60; i++) {
    try {
      observed = await total(end - day, end + day);
    } catch (error) {
      if (!/unambiguous/.test(error.message)) throw error;
    }
    if (observed?.toFixed(6) === "0.550000") break;
    await wait(2000);
  }
  assert.equal(observed?.toFixed(6), "0.550000");
  await assert.rejects(total(end - 3 * day, end - 2 * day), /unambiguous/);
  assert.equal(await total(end, end + day), 0.4);
  const sparse = await total(end - 3 * day, end);
  assert.equal(sparse.toFixed(6), "0.150000");
  console.log("Two idle days followed by one active day", sparse);
  await compare(0);
  await record(pool, "north", { ...row, id: "unmatched", input: 1 });
  await compare(0.000001);
  console.log(
    "Empty interval, tenant isolation, retry, UTC cutoff and one-microdollar mismatch passed",
  );
} finally {
  tls.close();
  await pool.end();
}
