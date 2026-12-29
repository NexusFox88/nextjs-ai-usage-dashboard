import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { streamText } from "ai";
import { db, login } from "../../../lib/db";
import { localInference } from "../../../lib/local";
import { recordStep } from "../../../lib/ledger";

function reply(status: number, body: unknown = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
export async function POST(req: Request) {
  if (!localInference()) return reply(404);
  if (req.headers.get("origin") !== process.env.BETTER_AUTH_URL)
    return reply(403);
  const data = await req.json().catch(() => null);
  if (
    typeof data?.workspace !== "string" ||
    typeof data?.prompt !== "string" ||
    !data.prompt.trim() ||
    data.prompt.length > 600 ||
    typeof data.id !== "string" ||
    !/^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.test(
      data.id,
    )
  )
    return reply(400);
  const session = () => login().api.getSession({ headers: req.headers });
  const viewer = await session();
  if (!viewer) return reply(401);
  const pool = db();
  const tenant = data.workspace;
  const member = async () =>
    !!(
      await pool.query(
        "select 1 from membership where tenant=$1 and subject=$2",
        [tenant, viewer.user.id],
      )
    ).rowCount;
  if (!(await member())) return reply(403);
  const port = Number(process.env.OLLAMA_PORT || 11434);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return reply(503);
  const model = "qwen3:4b-instruct";
  const provider = createOpenAICompatible({
    name: "ollama",
    includeUsage: true,
    baseURL: "http://127.0.0.1:" + port + "/v1",
  });
  // An ambiguous completion stays reserved. Never automatically repeat a model call.
  const reserved = await pool.query(
    "insert into inference_request(tenant, request_id) values($1,$2) on conflict do nothing returning accepted_at",
    [tenant, data.id],
  );
  if (!reserved.rowCount) return reply(409);
  try {
    const result = streamText({
      model: provider.chatModel(model),
      prompt: data.prompt,
      maxOutputTokens: 96,
      maxRetries: 0,
      abortSignal: AbortSignal.any([req.signal, AbortSignal.timeout(90000)]),
    });
    let answer = "";
    for await (const part of result.fullStream) {
      if (part.type === "error" || part.type === "abort") return reply(502);
      if (part.type === "text-delta") answer += part.text;
      if (
        part.type === "finish" &&
        !["error", "unknown"].includes(part.finishReason)
      ) {
        await recordStep(
          pool,
          tenant,
          {
            id: data.id,
            day: reserved.rows[0].accepted_at.toISOString().slice(0, 10),
            model,
            keyLabel: "local",
          },
          part.totalUsage,
        );
        if (
          (await session())?.session.id !== viewer.session.id ||
          !(await member())
        )
          return reply(403);
        return reply(200, { answer, id: data.id });
      }
    }
  } catch {
    return reply(502);
  }
  return reply(502);
}
