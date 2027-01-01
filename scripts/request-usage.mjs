import pg from "pg";

// Operator-only lookup. Run with a read-only role scoped to the workspace.
const [tenant, id] = process.argv.slice(2);
if (!tenant || !id || !process.env.DATABASE_URL)
  throw Error("Set DATABASE_URL and pass a workspace ID and a request UUID.");

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  // The reservation is a UUID, while usage_event also supports non-UUID IDs.
  const { rows } = await db.query(
    `select r.accepted_at, r.dispatched_at, r.provider, r.output_cap,
            coalesce(r.model,u.model) as model, coalesce(r.key_label,u.key_label) as key_label,
            u.input, u.output,
            case when u.request_id is not null then 'recorded'
                 when r.attempt_id is not null and r.dispatched_at is null
                   then case when r.accepted_at <= now() - interval '5 minutes'
                             then 'expired' else 'reserved' end
                 when coalesce(r.dispatched_at, r.accepted_at) > now() - interval '5 minutes'
                   then 'pending'
                 else 'unknown' end as status
       from inference_request r
       left join usage_event u on u.tenant = r.tenant
          and u.request_id = r.request_id::text and u.key_label = coalesce(r.key_label, 'local')
          and (r.model is null or u.model = r.model)
      where r.tenant = $1 and r.request_id = $2::uuid`,
    [tenant, id],
  );
  if (rows.length > 1)
    throw Error("Conflicting usage rows. Inspect before reconciling.");
  console.log(JSON.stringify(rows[0] ?? { status: "absent" }));
} finally {
  await db.end();
}
