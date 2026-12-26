import { NextResponse } from "next/server";
import { getBackendApiUrl, getBackendHeaders } from "@/lib/api-config";

export const dynamic = "force-dynamic";

async function forward(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const response = await fetch(`${getBackendApiUrl()}/api/v1/applications/${encodeURIComponent(id)}/live-browser`, {
      method: request.method,
      headers: getBackendHeaders(request),
    });
    if (response.status === 204) return new Response(null, { status: 204 });
    return NextResponse.json(await response.json().catch(() => ({})), { status: response.status });
  } catch {
    return NextResponse.json({ success: false, message: "The JobPilot server is not reachable." }, { status: 502 });
  }
}

export { forward as POST, forward as DELETE };
