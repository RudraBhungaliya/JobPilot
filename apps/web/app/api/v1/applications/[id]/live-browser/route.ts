import { NextResponse } from "next/server";
import { getBackendApiUrl, getBackendHeaders } from "@/lib/api-config";

export const dynamic = "force-dynamic";

async function forward(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = request.method === "POST" ? await request.text() : "";
  // Tells the server which browser JobPilot is open in.
  const brands = request.headers.get("sec-ch-ua");
  try {
    const response = await fetch(`${getBackendApiUrl()}/api/v1/applications/${encodeURIComponent(id)}/live-browser`, {
      method: request.method,
      headers: getBackendHeaders(request, { ...(brands ? { "Sec-CH-UA": brands } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }),
      body: body || undefined,
    });
    if (response.status === 204) return new Response(null, { status: 204 });
    return NextResponse.json(await response.json().catch(() => ({})), { status: response.status });
  } catch {
    return NextResponse.json({ success: false, message: "The JobPilot server is not reachable." }, { status: 502 });
  }
}

export { forward as POST, forward as DELETE };
