import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { generateText } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { db } from "../lib/db.ts";
import { record, recordStep, report } from "../lib/ledger.ts";
import { analyze, csv } from "../lib/metrics.ts";
test("AI SDK onFinish, concurrent duplicate delivery and same ID in two workspaces", async (t) => {
  assert.equal(process.env.SEED_DEMO, "1");
  assert(
    ["127.0.0.1", "localhost"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    ),
  );
  const pool = db();
  const a = randomUUID(),
    b = randomUUID();
  await pool.query(
    "insert into workspace(id,title,budget) values ($1,'A',100),($2,'B',100)",
    [a, b],
  );
  t.after(async () => {
    await pool.query("delete from usage_event where tenant in ($1,$2)", [a, b]);
    await pool.query("delete from workspace where id in ($1,$2)", [a, b]);
    await pool.end();
  });
  const model = new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [{ type: "text", text: "ok" }],
      finishReason: { unified: "stop", raw: "stop" },
      warnings: [],
      usage: {
        inputTokens: { total: 200, noCache: 200, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 50, text: 50, reasoning: 0 },
      },
    }),
  });
  const step = {
    id: "one",
    day: "2026-06-01",
    model: "Atlas",
    keyLabel: "worker",
  };
  await generateText({
    model,
    prompt: "Synthetic fixture",
    onFinish: async ({ totalUsage }) => {
      await recordStep(pool, a, step, totalUsage);
    },
  });
  const input = { ...step, input: 200, output: 50 };
  assert.deepEqual(await report(pool, a), [input]);
  assert.equal(await record(pool, a, input), "duplicate");
  await assert.rejects(
    record(pool, a, { ...input, input: 201 }),
    /Conflicting/,
  );
  await assert.rejects(
    record(pool, a, { ...input, keyLabel: "web" }),
    /Conflicting/,
  );
  await assert.rejects(record(pool, a, { ...input, input: -1 }), /Invalid/);
  await assert.rejects(
    record(pool, a, { ...input, model: "unknown" }),
    /Invalid/,
  );
  assert.deepEqual(
    (
      await Promise.all(
        [0, 1, 2].map(() => record(pool, b, { ...input, input: 900 })),
      )
    ).sort(),
    ["created", "duplicate", "duplicate"],
  );
  const x = analyze(await report(pool, a), "All", "All");
  assert.equal(x.spend, 0.00175);
  assert.equal((await report(pool, b))[0].input, 900);
  assert.equal(csv(x.rows).split("\r\n").length, 2);
});
