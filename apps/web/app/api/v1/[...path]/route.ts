import { getBackendApiUrl } from "@/lib/api-config";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path: string[] }> };

/** `authorization` comes from the session cookie, see proxy.ts. `sec-ch-ua` tells which browser JobPilot is open in. */
const REQUEST_HEADERS = ["accept", "authorization", "content-type", "last-event-id", "sec-ch-ua", "x-checkpoint-token", "x-request-id"];
const RESPONSE_HEADERS = ["cache-control", "content-disposition", "content-type", "ratelimit", "ratelimit-policy", "retry-after", "x-accel-buffering", "x-request-id"];

const failure = (status: number, message: string) => Response.json({ success: false, message }, { status, headers: { "Cache-Control": "no-store" } });

/** Passes every request on to the API as it is, and its answer back. */
async function forward(request: Request, { params }: Context) {
  const { path } = await params;
  if (path.some((segment) => segment === "." || segment === "..")) return failure(404, "This address does not exist.");
  const { search, searchParams } = new URL(request.url);

  const headers = new Headers();
  for (const name of REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // Links in emails carry the token in the address.
  const token = searchParams.get("token");
  if (token && path[0] === "applications" && !headers.has("x-checkpoint-token")) headers.set("x-checkpoint-token", token);

  // The proxy closest to this app adds the last address. Those before it can be made up.
  const visitor = request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  if (visitor) headers.set("x-forwarded-for", visitor);
  if (visitor && process.env.WEB_PROXY_SECRET) {
    headers.set("x-jobpilot-client-ip", visitor);
    headers.set("x-jobpilot-proxy-secret", process.env.WEB_PROXY_SECRET);
  }

  let body: BodyInit | undefined;
  if (!["GET", "HEAD"].includes(request.method)) {
    const sent = await request.arrayBuffer();
    if (sent.byteLength > 0) body = sent;
    else if (request.method !== "DELETE") {
      // The API reads a body on every change.
      body = "{}";
      headers.set("content-type", "application/json");
    }
  }

  let response: Response;
  try {
    // Ends with the visit, so that a closed page does not leave a live connection behind.
    response = await fetch(`${getBackendApiUrl()}/api/v1/${path.map(encodeURIComponent).join("/")}${search}`, {
      method: request.method, headers, body, cache: "no-store", redirect: "manual", signal: request.signal,
    });
  } catch {
    return failure(502, "JobPilot is not reachable. Please try again.");
  }

  const answer = new Headers({ "Cache-Control": "no-store" });
  for (const name of RESPONSE_HEADERS) {
    const value = response.headers.get(name);
    if (value) answer.set(name, value);
  }
  for (const cookie of response.headers.getSetCookie()) answer.append("set-cookie", cookie);
  return new Response([204, 205, 304].includes(response.status) ? null : response.body, { status: response.status, headers: answer });
}

export { forward as GET, forward as POST, forward as PUT, forward as PATCH, forward as DELETE };
