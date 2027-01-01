import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "../lib/db.ts";
import { reserve, markDispatched } from "../lib/reservations.ts";

test("only the current attempt can dispatch, even when a paused worker resumes", async (t) => {
  assert.equal(process.env.SEED_DEMO, "1");
  assert(
    ["localhost", "127.0.0.1"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    ),
  );
  const pool = db();
  const tenant = randomUUID(),
    id = randomUUID();
  const route = {
    provider: "ollama",
    model: "qwen3:4b-instruct",
    keyLabel: "local",
    outputCap: 96,
  };
  await pool.query(
    "insert into workspace(id,title,budget) values ($1,'Example',1)",
    [tenant],
  );
  t.after(async () => {
    await pool.query("delete from inference_request where tenant=$1", [tenant]);
    await pool.query("delete from workspace where id=$1", [tenant]);
    await pool.end();
  });
  const first = await reserve(pool, tenant, id, route);
  assert.ok(first);
  const expire = () =>
    pool.query(
      "update inference_request set accepted_at=now()-interval '6 minutes' where tenant=$1",
      [tenant],
    );
  await expire();
  assert.equal(await markDispatched(pool, tenant, id, first), undefined);
  assert.equal(
    await reserve(pool, tenant, id, { ...route, keyLabel: "changed" }),
    undefined,
  );
  const second = await reserve(pool, tenant, id, route);
  assert.ok(second);
  assert.notEqual(first, second);
  assert.equal(await markDispatched(pool, tenant, id, first), undefined);
  const results = await Promise.all(
    [1, 2].map(() => markDispatched(pool, tenant, id, second)),
  );
  assert.equal(results.filter(Boolean).length, 1);
  await expire();
  assert.equal(await reserve(pool, tenant, id, route), undefined);
});
