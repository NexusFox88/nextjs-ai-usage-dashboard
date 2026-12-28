import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { db } from "./db.ts";
import { embed, keyFor, revokeKey, viewerLifetime } from "./embed.ts";

async function transaction<T>(run: (client: PoolClient) => Promise<T>) {
  const client = await db().connect();
  try {
    await client.query("begin");
    const value = await run(client);
    await client.query("commit");
    return value;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function clerkViewer(
  login: string,
  tenant: string,
  membershipId: string,
  confirm: () => Promise<boolean>,
) {
  if (!process.env.BI_URL && !process.env.BI_BOARD && !process.env.BI_ISSUER)
    return;
  if (!process.env.CLERK_WEBHOOK_SIGNING_SECRET || !membershipId)
    throw Error("Configure Clerk membership revocation before embedding");
  const pool = db();
  const key = keyFor(login);
  const grant = randomUUID();
  await pool.query("delete from clerk_viewer where valid_until <= now()");

  // Lock the login row before changing its viewer policy. A webhook must
  // finish revoking the old grant before the new one replaces it.
  const session = await transaction(async (client) => {
    await client.query(
      `insert into clerk_viewer(access_key,membership_id,grant_id,valid_until)
       values ($1,$2,$3,now())
       on conflict(access_key) do update set
       membership_id=excluded.membership_id,grant_id=excluded.grant_id`,
      [key, membershipId, grant],
    );
    const viewer = await embed(login, tenant);
    await client.query(
      `update clerk_viewer set valid_until=clock_timestamp()+$2*interval '1 second'
       where access_key=$1`,
      [key, viewerLifetime],
    );
    return viewer;
  });

  // Publish the mapping before the final Clerk check. The login can change
  // organizations or receive a deletion event while that check is in flight.
  let allowed = false;
  try {
    allowed = await confirm();
    if (!allowed) return null;
    const current = await pool.query(
      "select 1 from clerk_viewer where access_key=$1 and grant_id=$2 and valid_until>now()",
      [key, grant],
    );
    return current.rowCount ? session : null;
  } finally {
    if (!allowed) await withdraw({ key, grant });
  }
}

export async function withdraw(
  by: { key: string; grant?: string } | { membership: string },
) {
  await transaction(async (client) => {
    // DELETE takes the same row lock as issuance. Rollback restores the
    // revocation lookup if the issuer is unavailable and Clerk retries.
    const { rows } = await client.query<{ access_key: string }>(
      `delete from clerk_viewer where valid_until>now()
        and ((access_key=$1 and ($2::uuid is null or grant_id=$2)) or membership_id=$3)
        returning access_key`,
      "key" in by
        ? [by.key, by.grant ?? null, null]
        : [null, null, by.membership],
    );
    for (const { access_key } of rows) await revokeKey(access_key);
  });
}
