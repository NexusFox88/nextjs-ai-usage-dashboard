import { db } from "../lib/db.ts";
import { projectCost } from "../lib/langfuse.ts";
import { report } from "../lib/ledger.ts";
import { analyze } from "../lib/metrics.ts";
const [workspace, start, end] = process.argv.slice(2);
if (
  !workspace ||
  ![start, end].every(
    (d) =>
      /^\d{4}-\d\d-\d\d$/.test(d) &&
      new Date(d).toISOString().slice(0, 10) === d,
  ) ||
  start >= end
)
  throw Error("Pass workspace, first UTC day and exclusive end day.");
const { LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY } =
  process.env;
try {
  const rows = (await report(db(), workspace)).filter(
    (row) => row.day >= start && row.day < end,
  );
  if (!rows.length) throw Error("No local observations");
  const local = analyze(rows, "All", "All").used;
  const remote = await projectCost(
    LANGFUSE_BASE_URL!,
    LANGFUSE_PUBLIC_KEY!,
    LANGFUSE_SECRET_KEY!,
    new Date(start),
    new Date(end),
  );
  const difference = Number((local - remote).toFixed(6));
  console.log(JSON.stringify({ local, remote, difference }));
  if (difference !== 0) process.exitCode = 1;
} finally {
  await db().end();
}
