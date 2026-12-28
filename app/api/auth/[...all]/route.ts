import { login } from "../../../../lib/db";
function handle(request: Request) {
  return process.env.AUTH_PROVIDER === "clerk"
    ? new Response(null, { status: 404 })
    : login().handler(request);
}
export { handle as GET, handle as POST };
