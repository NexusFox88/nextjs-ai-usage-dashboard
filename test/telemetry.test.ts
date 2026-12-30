import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createUsageTracker } from "@flash_board/usage";
import { generateText, isStepCount, jsonSchema, streamText, tool } from "ai-v7";
import { MockLanguageModelV4, simulateReadableStream } from "ai-v7/test";
import { db } from "../lib/db.ts";
import { usageTelemetry } from "../lib/usage-telemetry.mjs";

function counts(input: number | undefined, output: number) {
  return {
    inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: output, text: output, reasoning: 0 },
  };
}

test("AI SDK 7 records each tool step once and flags incomplete streams", async (t) => {
  assert.equal(process.env.SEED_DEMO, "1");
  assert(
    ["127.0.0.1", "localhost"].includes(
      new URL(process.env.DATABASE_URL!).hostname,
    ),
  );
  const storage = db();
  const tracker = createUsageTracker({ storage });
  await tracker.init();
  const a = randomUUID(),
    b = randomUUID(),
    id = randomUUID();
  t.after(async () => {
    await storage.query(
      "delete from flashboard_usage where workspace in ($1,$2)",
      [a, b],
    );
    await storage.end();
  });
  const gaps: unknown[] = [];
  const config = (workspaceId: string, requestId = id) =>
    usageTelemetry({
      tracker,
      workspaceId,
      requestId,
      onUnrecorded: (gap: unknown) => {
        gaps.push(gap);
      },
    });
  const telemetry = config(a);
  const model = new MockLanguageModelV4({
    modelId: "example",
    doGenerate: [
      {
        content: [
          {
            type: "tool-call",
            toolCallId: "sample",
            toolName: "lookup",
            input: "{}",
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        warnings: [],
        usage: counts(4, 2),
      },
      {
        content: [{ type: "text", text: "done" }],
        finishReason: { unified: "stop", raw: "stop" },
        warnings: [],
        usage: counts(10, 3),
      },
    ],
  });
  const result = await generateText({
    model,
    prompt: "Never store this",
    telemetry,
    stopWhen: isStepCount(2),
    tools: {
      lookup: tool({
        inputSchema: jsonSchema<Record<string, never>>({
          type: "object",
          properties: {},
        }),
        execute: async () => "private",
      }),
    },
  });
  assert.equal(result.steps.length, 2);
  const first = result.steps[0];
  await telemetry.integrations[0].onStepEnd(first);
  await config(b).integrations[0].onStepEnd(first);
  const recorded = await tracker.rows(a);
  assert.deepEqual(recorded.map((r) => [r.id, r.input, r.output]).sort(), [
    [id + ":0", 4, 2],
    [id + ":1", 10, 3],
  ]);
  assert.equal((await tracker.rows(b)).length, 1);
  assert.deepEqual(gaps, []);
  await telemetry.integrations[0].onStepEnd({
    ...first,
    usage: { ...first.usage, inputTokens: 15 },
  });
  const streamId = randomUUID();
  const stream = streamText({
    model: new MockLanguageModelV4({
      doStream: {
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: "answer" },
            { type: "text-end", id: "t" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: counts(undefined, 1),
            },
          ],
        }),
      },
    }),
    telemetry: config(a, streamId),
    prompt: "Sensitive input",
  });
  await stream.consumeStream();
  assert.equal(await stream.text, "answer");
  assert.deepEqual(gaps, [
    { workspaceId: a, requestId: id + ":0", reason: "write-unconfirmed" },
    { workspaceId: a, requestId: streamId + ":0", reason: "incomplete" },
  ]);
  assert.deepEqual(await tracker.rows(a), recorded);
});
