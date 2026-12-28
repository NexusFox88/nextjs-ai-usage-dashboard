import type { Pool } from "pg";
import type { LanguageModelUsage } from "ai";

export type Event = {
  id: string;
  day: string;
  model: string;
  keyLabel: string;
  input: number;
  output: number;
};
export const rates: Record<string, { input: number; output: number }> = {
  Swift: { input: 1, output: 4 },
  Atlas: { input: 5, output: 15 },
  Forge: { input: 3, output: 12 },
};
const valid = (v: unknown) =>
  typeof v === "string" && /^[A-Za-z0-9][a-zA-Z0-9._:-]{0,95}$/.test(v);
const tokens = (n: unknown) =>
  Number.isSafeInteger(n) && Number(n) >= 0 && Number(n) <= 100000000;
export async function record(db: Pool, tenant: string, e: Event) {
  if (
    !valid(tenant) ||
    !valid(e.id) ||
    !valid(e.keyLabel) ||
    !valid(e.model) ||
    !Object.hasOwn(rates, e.model) ||
    !/^\d{4}-\d\d-\d\d$/.test(e.day) ||
    !tokens(e.input) ||
    !tokens(e.output)
  )
    throw Error("Invalid usage or unknown rate");
  const args = [tenant, e.id, e.day, e.model, e.keyLabel, e.input, e.output];
  const saved = await db.query(
    "insert into usage_event (tenant,request_id,day,model,key_label,input,output) values ($1,$2,$3,$4,$5,$6,$7) on conflict(tenant,request_id) do nothing",
    args,
  );
  if (saved.rowCount === 1) return "created";
  // A separate statement gets a fresh snapshot after concurrent inserts commit.
  const same = await db.query(
    "select 1 from usage_event where tenant=$1 and request_id=$2 and day=$3 and model=$4 and key_label=$5 and input=$6 and output=$7",
    args,
  );
  if (!same.rowCount) throw Error("Conflicting replay");
  return "duplicate";
}
export function recordStep(
  db: Pool,
  tenant: string,
  step: Omit<Event, "input" | "output">,
  usage: LanguageModelUsage,
) {
  const { inputTokens, outputTokens } = usage;
  if (inputTokens == null || outputTokens == null)
    throw Error("Missing provider counts");
  return record(db, tenant, {
    ...step,
    input: inputTokens,
    output: outputTokens,
  });
}
export async function report(db: Pool, tenant: string) {
  const result = await db.query<Event>(
    'select request_id as id,day::text,model,key_label as "keyLabel",input,output from usage_event where tenant=$1 order by day desc,request_id limit 5001',
    [tenant],
  );
  if (result.rows.length > 5000)
    throw Error("Aggregate before serving more than 5000 requests");
  return result.rows;
}
