// Server-only cross-check for one dedicated Langfuse project. Aggregates are never events.
export async function projectCost(
  origin: string,
  publicKey: string,
  secret: string,
  from: Date,
  to: Date,
  send: typeof fetch = fetch,
) {
  const root = new URL(origin);
  if (
    !publicKey ||
    !secret ||
    root.protocol !== "https:" ||
    root.username ||
    root.password ||
    root.origin !== origin ||
    !(from < to)
  )
    throw Error("Check project origin, keys and UTC interval");
  const endpoint = new URL("/api/public/v2/metrics", root);
  endpoint.searchParams.set(
    "query",
    JSON.stringify({
      view: "observations",
      dimensions: [],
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
  if (
    !Array.isArray(data) ||
    data.length !== 1 ||
    !Number.isSafeInteger(data[0]?.count_count) ||
    data[0].count_count <= 0 ||
    !Number.isFinite(data[0]?.sum_totalCost) ||
    data[0].sum_totalCost < 0
  )
    throw Error("No unambiguous project total");
  return data[0].sum_totalCost as number;
}
