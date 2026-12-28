import { clerkMiddleware } from "@clerk/nextjs/server";
import {
  NextResponse,
  type NextRequest,
  type NextFetchEvent,
} from "next/server";
export default function proxy(req: NextRequest, ev: NextFetchEvent) {
  return process.env.AUTH_PROVIDER === "clerk"
    ? clerkMiddleware()(req, ev)
    : NextResponse.next();
}
export const config = { matcher: ["/", "/api/report"] };
