import { embed, revoke } from "../../../lib/embed";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { db, login } from "../../../lib/db";
import { report } from "../../../lib/ledger";
const reply = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Cookie, Authorization",
    },
  });
export function GET(request: Request) {
  return handle(request, false);
}
export function POST(request: Request) {
  const origin = process.env.APP_ORIGIN || process.env.BETTER_AUTH_URL;
  if (!origin || request.headers.get("origin") !== origin)
    return reply({}, 403);
  return handle(request, true);
}
async function handle(request: Request, withViewer: boolean) {
  let loginId: string;
  try {
    const selected = new URL(request.url).searchParams.get("workspace");
    let options: { id: string; title: string; budget: number }[];
    if (process.env.AUTH_PROVIDER === "clerk") {
      const { userId, orgId, sessionId } = await auth();
      if (!userId || !orgId || !sessionId) return reply({}, 401);
      loginId = "clerk:" + sessionId;
      const orgs = await (
        await clerkClient()
      ).organizations.getOrganizationMembershipList({
        organizationId: orgId,
        userId: [userId],
        limit: 1,
      });
      if (
        !orgs.data.some(
          (m) =>
            m.organization.id === orgId && m.publicUserData?.userId === userId,
        )
      ) {
        if (withViewer) await revoke(loginId);
        return reply({}, 403);
      }
      options = (
        await db().query(
          "select id,title,budget from workspace where clerk_org=$1",
          [orgId],
        )
      ).rows;
    } else {
      const viewer = await login().api.getSession({ headers: request.headers });
      if (!viewer) return reply({}, 401);
      loginId = "better:" + viewer.session.id;
      options = (
        await db().query(
          "select w.id,w.title,w.budget from workspace w join membership m on w.id=m.tenant where m.subject=$1 order by w.id desc",
          [viewer.user.id],
        )
      ).rows;
    }
    const current =
      selected === null ? options[0] : options.find((w) => w.id === selected);
    if (!current) {
      if (withViewer) await revoke(loginId);
      return reply({}, 403);
    }
    const events = await report(db(), current.id);
    const url = withViewer ? await embed(loginId, current.id) : undefined;
    if (url && process.env.AUTH_PROVIDER !== "clerk") {
      const session = await login().api.getSession({
        headers: request.headers,
      });
      if (
        !session ||
        "better:" + session.session.id !== loginId ||
        !(
          await db().query(
            "select 1 from membership where subject=$1 and tenant=$2",
            [session.user.id, current.id],
          )
        ).rowCount
      ) {
        await revoke(loginId);
        return reply({}, 403);
      }
    }
    return reply({ options, current, events, url });
  } catch {
    return reply({ error: "Report unavailable" }, 503);
  }
}
