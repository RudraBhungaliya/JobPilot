import { NextResponse } from "next/server";
import { getBackendApiUrl, getBackendHeaders } from "@/lib/api-config";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const response = await fetch(`${getBackendApiUrl()}/api/v1/applications/${encodeURIComponent(id)}/live-browser`, {
      method: "POST",
      headers: getBackendHeaders(request),
    });
    return NextResponse.json(await response.json().catch(() => ({})), { status: response.status });
  } catch {
    return NextResponse.json({ success: false, message: "The JobPilot server is not reachable." }, { status: 502 });
  }
}
