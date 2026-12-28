// Dedicated local services, synthetic identities, signed fixture events.
// No Clerk account or real credentials are used by this check.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { Webhook } from "standardwebhooks";
import { POST } from "../app/api/webhooks/clerk/route.ts";
import { clerkViewer } from "../lib/clerk-viewer.ts";
import { db } from "../lib/db.ts";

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
  const url = await clerkViewer(
    "clerk:" + login,
    workspace,
    member,
    async () => true,
  );
  assert(url);
  const token = new URLSearchParams(new URL(url).hash.slice(1)).get("token");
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
  console.log(
    "Signed Clerk fixtures passed: membership, session, scope, stale events, retry and replay",
  );
} finally {
  await db().end();
}
