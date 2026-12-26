import { NextResponse, type NextRequest } from "next/server";

const SESSION_COOKIE = "jobpilot_session";

/** Passes the session on to the API, and refuses changes that another website asks for. */
export function proxy(request: NextRequest) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (origin && !["GET", "HEAD", "OPTIONS"].includes(request.method) && (!URL.canParse(origin) || new URL(origin).host !== host)) {
    return NextResponse.json({ success: false, message: "This request came from another website." }, { status: 403 });
  }

  const headers = new Headers(request.headers);
  const session = request.cookies.get(SESSION_COOKIE)?.value;
  if (session) headers.set("authorization", `Bearer ${session}`);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: "/api/v1/:path*" };
