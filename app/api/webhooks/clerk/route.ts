import { verifyWebhook } from "@clerk/backend/webhooks";
import { withdraw } from "../../../../lib/clerk-viewer.ts";
import { keyFor } from "../../../../lib/embed.ts";

export async function POST(request: Request) {
  const reply = (status: number) => new Response(null, { status });
  if (process.env.AUTH_PROVIDER !== "clerk") return reply(404);
  if (!process.env.CLERK_WEBHOOK_SIGNING_SECRET) return reply(503);
  let event;
  try {
    event = await verifyWebhook(request);
  } catch {
    return reply(400);
  }
  try {
    switch (event.type) {
      case "session.ended":
      case "session.removed":
      case "session.revoked":
        if (!event.data?.id || typeof event.data.id !== "string")
          return reply(400);
        await withdraw({ key: keyFor("clerk:" + event.data.id) });
        break;
      case "organizationMembership.deleted":
        if (!event.data?.id || typeof event.data.id !== "string")
          return reply(400);
        await withdraw({ membership: event.data.id });
        break;
    }
    return reply(204);
  } catch {
    return reply(503);
  }
}
