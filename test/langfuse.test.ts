import { test } from "node:test";
import assert from "node:assert/strict";
import { projectCost } from "../lib/langfuse.ts";

test("Langfuse v2 uses UTC range, fails on missing totals and never treats them as zero", async () => {
  const args = [
    "https://region.example",
    "public",
    "synthetic",
    new Date("2026-06-01"),
    new Date("2026-06-15"),
  ] as const;
  const value = await projectCost(...args, async (url, init) => {
    const u = new URL(String(url));
    assert.equal(u.pathname, "/api/public/v2/metrics");
    assert.equal(init?.redirect, "error");
    assert(!u.toString().includes("synthetic"));
    const q = JSON.parse(u.searchParams.get("query")!);
    assert.equal(q.fromTimestamp, args[3].toISOString());
    assert.deepEqual(q.timeDimension, { granularity: "day" });
    assert.equal(q.config.row_limit, 1000);
    assert.equal(q.toTimestamp, args[4].toISOString());
    assert.deepEqual(q.metrics, [
      { measure: "totalCost", aggregation: "sum" },
      { measure: "count", aggregation: "count" },
    ]);
    return Response.json({
      data: [
        {
          time_dimension: args[3].toISOString(),
          sum_totalCost: 255.216,
          count_count: 126,
        },
      ],
    });
  });
  assert.equal(value, 255.216);
  await assert.rejects(
    projectCost(...args, async () => Response.json({ data: [] })),
    /unambiguous/,
  );
  await assert.rejects(
    projectCost(...args, async () => new Response("", { status: 403 })),
    /unavailable/,
  );
});

test("An empty project cannot reconcile a zero-cost day", async () => {
  const cost = (row: unknown) =>
    projectCost(
      "https://region.example",
      "test",
      "synthetic",
      new Date(0),
      new Date(86400000),
      async () =>
        Response.json({
          data: [
            { time_dimension: "1970-01-01T00:00:00Z", ...(row as object) },
          ],
        }),
    );
  assert.equal(await cost({ sum_totalCost: 0, count_count: 1 }), 0);
  for (const count_count of [undefined, null, 0, -1, 1.5, "0"]) {
    await assert.rejects(
      cost({ sum_totalCost: 0, count_count }),
      /unambiguous/,
    );
  }
  for (const sum_totalCost of [undefined, null, -1, "0"]) {
    await assert.rejects(
      cost({ sum_totalCost, count_count: 1 }),
      /unambiguous/,
    );
  }
});

test("UTC totals exclude midnight of the next day and refuse duplicate or truncated buckets", async () => {
  const run = (data: unknown[], to = "2026-06-03") =>
    projectCost(
      "https://region.example",
      "test",
      "test",
      new Date("2026-06-01"),
      new Date(to),
      async () => Response.json({ data }),
    );
  const first = {
    time_dimension: "2026-06-01T00:00:00.000000Z",
    sum_totalCost: 1.25,
    count_count: 2,
  };
  const second = { ...first, time_dimension: "2026-06-02T00:00:00Z" };
  const midnight = {
    ...first,
    time_dimension: "2026-06-03T00:00:00Z",
    sum_totalCost: 11,
  };
  assert.equal(await run([second, midnight, first]), 2.5);
  const idle = {
    time_dimension: "2026-06-02",
    sum_totalCost: null,
    count_count: 0,
  };
  assert.equal(await run([first, idle, midnight]), 1.25);
  for (const rows of [
    [idle, midnight],
    [first, { ...idle, sum_totalCost: 11 }],
    [first, first],
    [midnight],
    [{}],
    [{ ...first, time_dimension: "2026-06-01T10:00:00Z" }],
  ]) {
    await assert.rejects(run(rows), /unambiguous/);
  }
  await assert.rejects(run([first], "2030-01-01"), /interval/);
});
