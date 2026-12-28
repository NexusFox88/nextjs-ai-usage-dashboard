import { createViewerClient } from "@flash_board/client/viewer";
import { createClient } from "@flash_board/client";
import { createHash } from "node:crypto";
export const viewerLifetime = 120;
export const keyFor = (login: string) =>
  createHash("sha256").update(login).digest("hex");
function context() {
  const { BI_URL, BI_BOARD, BI_ISSUER } = process.env;
  if (!BI_URL && !BI_BOARD && !BI_ISSUER) return;
  if (!BI_URL || !BI_BOARD || !BI_ISSUER) throw Error("Incomplete host setup");
  const client = createClient({
    baseUrl: BI_URL,
    token: BI_ISSUER,
    timeoutMs: 5000,
  });
  return {
    client,
    baseUrl: BI_URL,
    board: BI_BOARD,
    origin: new URL(BI_URL).origin,
  };
}
export async function revokeKey(accessKey: string) {
  const c = context();
  if (!c) throw Error("Missing embed issuer");
  await c.client.revokeEmbedSessions(c.board, { accessKey });
}
export async function revoke(login: string) {
  const c = context();
  if (c)
    await c.client.revokeEmbedSessions(c.board, { accessKey: keyFor(login) });
}
export async function embed(login: string, tenant: string) {
  const c = context();
  if (!c) return;
  const grant = await c.client.createEmbed(c.board, {
    accessKey: keyFor(login),
    expiresIn: viewerLifetime,
    allowedOrigins: [c.origin],
    rowFilters: [{ field: "tenant", op: "eq", value: tenant }],
    permissions: {},
  });
  if (new URL(grant.url).origin !== c.origin)
    throw Error("Unexpected embed origin");
  return grant;
}

// The React view returns only the saved chart's result. Never query as the issuer.
export async function outputByModel(token: string) {
  const c = context();
  if (!c) throw Error("Missing embed configuration");
  const viewer = createViewerClient({
    baseUrl: c.baseUrl,
    token,
    timeoutMs: 5000,
    fetch: (url, options) =>
      fetch(url, {
        ...options,
        cache: "no-store",
        headers: { ...options?.headers, Origin: c.origin },
      }),
  });
  const result = await viewer.queryChart(c.board, "outputs");
  if (result.truncated) throw Error("Incomplete output totals");
  const rows = result.rows.map(({ model, tokens }) => ({ model, tokens }));
  return {
    columns: ["model", "tokens"],
    rows,
    rowCount: rows.length,
    truncated: false,
  };
}
