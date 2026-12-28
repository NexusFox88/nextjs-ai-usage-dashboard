import { db } from "./db.ts";
import { embed, keyFor, revokeKey, viewerLifetime } from "./embed.ts";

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
  await pool.query("delete from clerk_viewer where valid_until <= now()");
  // Bind the new grant before rechecking Clerk so removal cannot go unnoticed
  // between a membership lookup and the first read of the iframe.
  const url = await embed(login, tenant);
  let allowed = false;
  try {
    await pool.query(
      `insert into clerk_viewer(access_key,membership_id,valid_until)
       values ($1,$2,now()+$3*interval '1 second')
       on conflict(access_key) do update set
       membership_id=excluded.membership_id,valid_until=excluded.valid_until`,
      [key, membershipId, viewerLifetime],
    );
    allowed = await confirm();
    return allowed ? url : null;
  } finally {
    if (!allowed) await revokeKey(key);
  }
}

// Leave rows available for retry until the issuer confirms revocation.
export async function withdraw(by: { key: string } | { membership: string }) {
  const pool = db();
  const { rows } = await pool.query<{
    access_key: string;
    membership_id: string;
  }>(
    `select access_key,membership_id from clerk_viewer
      where (access_key=$1 or membership_id=$2) and valid_until>now()`,
    "key" in by ? [by.key, null] : [null, by.membership],
  );
  for (const { access_key, membership_id } of rows) {
    await revokeKey(access_key);
    await pool.query(
      "delete from clerk_viewer where access_key=$1 and membership_id=$2",
      [access_key, membership_id],
    );
  }
}
