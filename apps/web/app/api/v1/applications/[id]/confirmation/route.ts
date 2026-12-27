import { NextResponse } from "next/server";
import { getBackendApiUrl, getBackendHeaders } from "@/lib/api-config";

export const dynamic = "force-dynamic";

/** The picture of the employer's confirmation. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const token = new URL(request.url).searchParams.get("token");
  try {
    const response = await fetch(`${getBackendApiUrl()}/api/v1/applications/${encodeURIComponent(id)}/confirmation`, {
      headers: getBackendHeaders(request, token ? { "X-Checkpoint-Token": token } : {}),
      cache: "no-store",
    });
    return new Response(response.body, { status: response.status, headers: { "Cache-Control": "private, no-store", "Content-Type": response.headers.get("content-type") ?? "application/json" } });
  } catch {
    return NextResponse.json({ success: false, message: "The JobPilot server is not reachable." }, { status: 502 });
  }
}
