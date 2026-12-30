import { NextResponse, type NextRequest } from "next/server";
import { getBackendApiUrl } from "@/lib/api-config";

const SESSION_COOKIE = "jobpilot_session";

/**
 * Straight to the API: a live connection would keep a function running for as
 * long as the page is open, and functions do not accept large uploads.
 */
const DIRECT = ["/api/v1/events", "/api/v1/resumes"];

/** Passes the session on to the API, and refuses changes that another website asks for. */
export function proxy(request: NextRequest) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (origin && !["GET", "HEAD", "OPTIONS"].includes(request.method) && (!URL.canParse(origin) || new URL(origin).host !== host)) {
    return NextResponse.json({ success: false, message: "This request came from another website." }, { status: 403 });
  }

  const api = getBackendApiUrl();
  if (!api) {
    console.error("JOBPILOT_API_URL is not set. Enter the address of the API in the settings of the web app.");
    return NextResponse.json({ success: false, message: "JobPilot is not reachable. Please try again." }, { status: 503 });
  }

  const headers = new Headers(request.headers);
  const session = request.cookies.get(SESSION_COOKIE)?.value;
  if (session) headers.set("authorization", `Bearer ${session}`);
  // Read on every request, so the address is a setting and not part of the build.
  const { pathname, search } = request.nextUrl;
  if (DIRECT.includes(pathname)) return NextResponse.rewrite(new URL(`${api}${pathname}${search}`), { request: { headers } });
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: "/api/v1/:path*" };
