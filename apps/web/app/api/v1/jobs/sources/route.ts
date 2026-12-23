import { NextResponse } from "next/server";
import { getBackendApiUrl, getBackendHeaders } from "@/lib/api-config";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const response = await fetch(`${getBackendApiUrl()}/api/v1/jobs/sources${new URL(request.url).search}`, { headers: getBackendHeaders(request), cache: "no-store" });
    return NextResponse.json(await response.json(), { status: response.status });
  } catch {
    return NextResponse.json({ success: false, message: "The JobPilot server is not reachable." }, { status: 502 });
  }
}
