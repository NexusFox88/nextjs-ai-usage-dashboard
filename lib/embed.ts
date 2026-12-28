import { createClient } from "@flash_board/client";
import { createHash } from "node:crypto";
function context(login: string) {
  const { BI_URL, BI_BOARD, BI_ISSUER } = process.env;
  if (!BI_URL && !BI_BOARD && !BI_ISSUER) return;
  if (!BI_URL || !BI_BOARD || !BI_ISSUER) throw Error("Incomplete host setup");
  const client = createClient({ baseUrl: BI_URL, token: BI_ISSUER });
  const accessKey = createHash("sha256").update(login).digest("hex");
  return { client, accessKey, board: BI_BOARD, origin: new URL(BI_URL).origin };
}
export async function revoke(login: string) {
  const c = context(login);
  if (c)
    await c.client.revokeEmbedSessions(c.board, { accessKey: c.accessKey });
}
export async function embed(login: string, tenant: string) {
  const c = context(login);
  if (!c) return;
  const grant = await c.client.createEmbed(c.board, {
    accessKey: c.accessKey,
    expiresIn: 120,
    allowedOrigins: [c.origin],
    rowFilters: [{ field: "tenant", op: "eq", value: tenant }],
    permissions: {},
  });
  if (new URL(grant.url).origin !== c.origin)
    throw Error("Unexpected embed origin");
  return grant.url;
}
