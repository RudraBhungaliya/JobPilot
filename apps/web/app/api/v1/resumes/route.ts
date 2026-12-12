import { NextResponse } from "next/server";
import { getBackendApiUrl, getBackendHeaders } from "@/lib/api-config";

export async function GET(request: Request) {
  try {
    const response = await fetch(`${getBackendApiUrl()}/api/v1/resumes`, {
      headers: getBackendHeaders(request),
      cache: "no-store",
    });
    return NextResponse.json(await response.json(), { status: response.status });
  } catch {
    return NextResponse.json({ success: false, message: "Resume service is unavailable." }, { status: 502 });
  }
}

export async function POST(request: Request) {
  try {
    const incoming = await request.formData();
    const forwardForm = new FormData();
    for (const [key, value] of incoming.entries()) {
      forwardForm.append(key, value);
    }

    const headers = getBackendHeaders(request);
    delete (headers as any)["Content-Type"];
    delete (headers as any)["content-type"];

    const response = await fetch(`${getBackendApiUrl()}/api/v1/resumes`, {
      method: "POST",
      headers,
      body: forwardForm,
      cache: "no-store",
    });
    const text = await response.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = { success: false, message: text || "Invalid response from resume service" };
    }
    return NextResponse.json(json, { status: response.status });
  } catch (err: any) {
    return NextResponse.json({ success: false, message: err?.message || "Resume upload service is unavailable." }, { status: 502 });
  }
}
