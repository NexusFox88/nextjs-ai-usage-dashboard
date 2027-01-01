import type { Pool } from "pg";

// A fresh attempt ID fences out a paused worker that wakes after a retry.
export async function reserve(
  pool: Pool,
  tenant: string,
  id: string,
  route: {
    provider: string;
    model: string;
    keyLabel: string;
    outputCap: number;
  },
) {
  const result = await pool.query<{ attempt_id: string }>(
    `insert into inference_request as r
        (tenant, request_id, attempt_id, provider, model, key_label, output_cap)
     select $1, $2::uuid, gen_random_uuid(), $3, $4, $5, $6
      where not exists (
        select 1 from usage_event where tenant=$1 and request_id=$2::uuid::text
      )
     on conflict (tenant, request_id) do update
        set attempt_id=excluded.attempt_id, accepted_at=excluded.accepted_at
      where r.attempt_id is not null and r.dispatched_at is null
        and r.accepted_at <= now() - interval '5 minutes'
        and (r.provider,r.model,r.key_label,r.output_cap) =
            (excluded.provider,excluded.model,excluded.key_label,excluded.output_cap)
     returning attempt_id`,
    [tenant, id, route.provider, route.model, route.keyLabel, route.outputCap],
  );
  return result.rows[0]?.attempt_id;
}

// Commit before contacting the provider. A failure after this point is ambiguous.
export async function markDispatched(
  pool: Pool,
  tenant: string,
  id: string,
  attempt: string,
) {
  const result = await pool.query<{ accepted_at: Date }>(
    `update inference_request set dispatched_at=clock_timestamp()
      where tenant=$1 and request_id=$2 and attempt_id=$3
        and dispatched_at is null
        and accepted_at > now() - interval '5 minutes'
     returning accepted_at`,
    [tenant, id, attempt],
  );
  return result.rows[0]?.accepted_at;
}
