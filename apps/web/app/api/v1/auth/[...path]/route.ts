import { NextResponse } from "next/server";
import { getBackendApiUrl, getBackendHeaders } from "@/lib/api-config";

type Context = { params: Promise<{ path: string[] }> };

/** Passes sign-in requests on, together with the session cookie that comes back. */
async function forward(request: Request, { params }: Context) {
  const path = (await params).path.map(encodeURIComponent).join("/");
  const visitor = request.headers.get("x-forwarded-for");
  const body = request.method === "GET" ? undefined : (await request.text()) || "{}";
  try {
    const response = await fetch(`${getBackendApiUrl()}/api/v1/auth/${path}`, {
      method: request.method,
      headers: getBackendHeaders(request, { ...(body ? { "Content-Type": "application/json" } : {}), ...(visitor ? { "X-Forwarded-For": visitor } : {}) }),
      body,
      cache: "no-store",
    });
    const headers = new Headers({ "Cache-Control": "no-store" });
    for (const name of ["content-type", "content-disposition", "retry-after"]) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return NextResponse.json({ success: false, message: "JobPilot is not reachable. Please try again." }, { status: 502 });
  }
}

export { forward as GET, forward as POST };
