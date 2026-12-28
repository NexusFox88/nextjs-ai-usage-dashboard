// Dedicated local services, synthetic identities, signed fixture events.
// No Clerk account or real credentials are used by this check.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Webhook } from "standardwebhooks";
import { POST } from "../app/api/webhooks/clerk/route.ts";
import { clerkViewer } from "../lib/clerk-viewer.ts";
import { db } from "../lib/db.ts";
import { outputByModel } from "../lib/embed.ts";

const bi = process.env.BI_URL!;
assert.equal(process.env.SEED_DEMO, "1");
for (const url of [bi, process.env.DATABASE_URL!])
  assert.equal(new URL(url).hostname, "127.0.0.1");
const secret = "whsec_" + randomBytes(32).toString("base64");
const signer = new Webhook(secret);
function event(type: string, id: string, age = 0, corrupt = false) {
  const sent = new Date(Date.now() - age);
  const mid = randomUUID();
  const payload = JSON.stringify({ object: "event", type, data: { id } });
  return new Request("http://127.0.0.1/api/webhooks/clerk", {
    method: "POST",
    headers: {
      "svix-id": mid,
      "svix-timestamp": String(Math.floor(sent.getTime() / 1000)),
      "svix-signature": signer.sign(mid, sent, payload),
    },
    body: corrupt ? payload + " " : payload,
  });
}
async function issue(login: string, member: string, workspace = "studio") {
  const grant = await clerkViewer(
    "clerk:" + login,
    workspace,
    member,
    async () => true,
  );
  assert(grant);
  const { token } = grant;
  assert(token);
  return async () =>
    (
      await fetch(bi + "/api/dashboards/" + process.env.BI_BOARD + "/read", {
        method: "POST",
        headers: { origin: bi, authorization: "Bearer " + token },
      })
    ).status;
}
try {
  const removed = () => event("organizationMembership.deleted", "mem_north");
  process.env.AUTH_PROVIDER = "better-auth";
  assert.equal((await POST(removed())).status, 404);
  process.env.AUTH_PROVIDER = "clerk";
  delete process.env.CLERK_WEBHOOK_SIGNING_SECRET;
  assert.equal((await POST(removed())).status, 503);
  await assert.rejects(issue("s1", "mem_north"), /Configure Clerk/);
  process.env.CLERK_WEBHOOK_SIGNING_SECRET = secret;
  const chart = await clerkViewer(
    "clerk:chart",
    "studio",
    "mem_north",
    async () => true,
  );
  assert(chart);
  const data = await outputByModel(chart.token);
  assert.equal(
    data.rows.reduce((n, row) => n + Number(row.tokens), 0),
    11169000,
  );
  const a = await issue("s1", "mem_north");
  const b = await issue("s2", "mem_north");
  const other = await issue("s3", "mem_paper", "paper");
  assert.equal(await a(), 200);
  assert.equal(
    (await POST(event("organizationMembership.deleted", "mem_north", 0, true)))
      .status,
    400,
  );
  assert.equal(
    (await POST(event("organizationMembership.deleted", "mem_north", 600000)))
      .status,
    400,
  );
  assert.equal(
    (await POST(event("organizationMembership.deleted", ""))).status,
    400,
  );
  assert.equal((await POST(event("session.created", "s1"))).status, 204);
  assert.equal(await a(), 200);
  const issuer = process.env.BI_ISSUER!;
  delete process.env.BI_ISSUER;
  assert.equal((await POST(removed())).status, 503);
  process.env.BI_ISSUER = issuer;
  assert.equal(await a(), 200);
  const signed = removed();
  assert.equal((await POST(signed.clone())).status, 204);
  assert.equal((await POST(signed)).status, 204);
  await assert.rejects(outputByModel(chart.token), { status: 403 });
  assert.equal(await a(), 403);
  assert.equal(await b(), 403);
  assert.equal(await other(), 200);
  const switched = await issue("s3", "mem_west");
  assert.equal(await other(), 403);
  assert.equal(
    (await POST(event("organizationMembership.deleted", "mem_paper"))).status,
    204,
  );
  assert.equal(await switched(), 200);
  for (const type of ["session.ended", "session.removed", "session.revoked"]) {
    const viewer = await issue("another", "mem_west");
    assert.equal(await viewer(), 200);
    assert.equal((await POST(event(type, "another"))).status, 204);
    assert.equal(await viewer(), 403);
    assert.equal(await switched(), 200);
  }
  assert.equal(
    await clerkViewer("clerk:s4", "paper", "mem_lost", async () => false),
    null,
  );
  await assert.rejects(
    clerkViewer("clerk:s4", "paper", "mem_lost", async () => {
      throw Error("unavailable");
    }),
    /unavailable/,
  );
  // A row created before the grant_id migration must still be revocable.
  const previous = await issue("legacy", "mem_legacy");
  const updated = await db().query(
    "update clerk_viewer set grant_id=null where membership_id=$1",
    ["mem_legacy"],
  );
  assert.equal(updated.rowCount, 1);
  assert.equal(
    (await POST(event("organizationMembership.deleted", "mem_legacy"))).status,
    204,
  );
  assert.equal(await previous(), 403);
  // A slow response from the previous tab cannot revoke a newer grant,
  // even if both tabs use the same membership.
  for (const next of ["mem_next", "mem_previous"]) {
    let current: (() => Promise<number>) | undefined;
    const stale = await clerkViewer(
      "clerk:race",
      "studio",
      "mem_previous",
      async () => {
        current = await issue(
          "race",
          next,
          next === "mem_next" ? "paper" : "studio",
        );
        return false;
      },
    );
    assert.equal(stale, null);
    assert(current);
    assert.equal(await current(), 200);
    assert.equal(
      (await POST(event("organizationMembership.deleted", next))).status,
      204,
    );
    assert.equal(await current(), 403);
  }
  const removedWhileChecking = await clerkViewer(
    "clerk:late",
    "studio",
    "mem_late",
    async () => {
      assert.equal(
        (await POST(event("organizationMembership.deleted", "mem_late")))
          .status,
        204,
      );
      return true;
    },
  );
  assert.equal(removedWhileChecking, null);
  const superseded = await clerkViewer(
    "clerk:two",
    "studio",
    "mem_old",
    async () => {
      const newViewer = await issue("two", "mem_new", "paper");
      assert.equal(await newViewer(), 200);
      return true;
    },
  );
  assert.equal(superseded, null);
  console.log(
    "Overlapping confirmations and revocation during grant issuance passed",
  );
  console.log(
    "Signed Clerk fixtures passed: membership, session, scope, stale events, retry and replay",
  );
} finally {
  await db().end();
}
