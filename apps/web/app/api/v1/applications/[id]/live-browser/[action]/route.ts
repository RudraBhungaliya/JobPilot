import { NextResponse } from "next/server";
import { getBackendApiUrl, getBackendHeaders } from "@/lib/api-config";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; action: string }> };

/** Pictures of the employer's page, and what the candidate does on it. Nothing is kept. */
async function forward(request: Request, { params }: Context) {
  const { id, action } = await params;
  const body = request.method === "POST" ? await request.text() : undefined;
  try {
    const response = await fetch(`${getBackendApiUrl()}/api/v1/applications/${encodeURIComponent(id)}/live-browser/${encodeURIComponent(action)}`, {
      method: request.method,
      headers: getBackendHeaders(request, body === undefined ? {} : { "Content-Type": "application/json" }),
      body,
      cache: "no-store",
    });
    const type = response.headers.get("content-type");
    return new Response(response.body, { status: response.status, headers: { "Cache-Control": "no-store", ...(type ? { "Content-Type": type } : {}) } });
  } catch {
    return NextResponse.json({ success: false, message: "The JobPilot server is not reachable." }, { status: 502 });
  }
}

export { forward as GET, forward as POST };
