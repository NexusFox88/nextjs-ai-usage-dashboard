// Server-only cross-check for one dedicated Langfuse project. Aggregates are never events.
export async function projectCost(
  origin: string,
  publicKey: string,
  secret: string,
  from: Date,
  to: Date,
  send: typeof fetch = fetch,
) {
  const day = 86400000;
  const root = new URL(origin);
  if (
    !publicKey ||
    !secret ||
    root.protocol !== "https:" ||
    root.username ||
    root.password ||
    root.origin !== origin ||
    !(from < to) ||
    from.getTime() % day !== 0 ||
    to.getTime() % day !== 0 ||
    (to.getTime() - from.getTime()) / day > 999
  )
    throw Error(
      "Check project origin, keys and UTC interval (1–999 whole days)",
    );
  const endpoint = new URL("/api/public/v2/metrics", root);
  endpoint.searchParams.set(
    "query",
    JSON.stringify({
      view: "observations",
      dimensions: [],
      timeDimension: { granularity: "day" },
      config: { row_limit: 1000 },
      metrics: [
        { measure: "totalCost", aggregation: "sum" },
        { measure: "count", aggregation: "count" },
      ],
      filters: [],
      fromTimestamp: from.toISOString(),
      toTimestamp: to.toISOString(),
    }),
  );
  const response = await send(endpoint, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization:
        "Basic " + Buffer.from(publicKey + ":" + secret).toString("base64"),
    },
  });
  if (!response.ok) throw Error("Langfuse metrics unavailable");
  const { data } = await response.json();
  // v4.106 includes observations exactly at toTimestamp. Discard the next
  // UTC bucket instead of shaving a millisecond off a microsecond clock.
  if (!Array.isArray(data)) throw Error("No unambiguous project total");
  const seen = new Set<number>();
  let total: number | undefined;
  for (const row of data) {
    const stamp = row?.time_dimension;
    const time = typeof stamp === "string" ? Date.parse(stamp) : NaN;
    if (
      !Number.isFinite(time) ||
      time % day !== 0 ||
      time < from.getTime() ||
      time > to.getTime() ||
      seen.has(time)
    )
      throw Error("No unambiguous project total");
    seen.add(time);
    if (time === to.getTime()) continue;
    // Langfuse fills idle dates. They contribute nothing and cannot by
    // themselves establish a successful zero-dollar reconciliation.
    if (
      row.count_count === 0 &&
      (row.sum_totalCost === null || row.sum_totalCost === 0)
    )
      continue;
    if (
      !Number.isSafeInteger(row.count_count) ||
      row.count_count <= 0 ||
      !Number.isFinite(row.sum_totalCost) ||
      row.sum_totalCost < 0
    )
      throw Error("No unambiguous project total");
    total = (total ?? 0) + row.sum_totalCost;
  }
  if (total === undefined || !Number.isFinite(total))
    throw Error("No unambiguous project total");
  return total;
}
