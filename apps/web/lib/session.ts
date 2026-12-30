export interface Session {
  user: { id: string; email: string };
  /** Development without a sign-in. */
  localMode: boolean;
}

/** null: signed out. undefined: the server could not say. */
export async function readSession(): Promise<Session | null | undefined> {
  const response = await fetch("/api/v1/auth/me", { cache: "no-store" }).catch(() => null);
  if (response?.status === 401) return null;
  return response?.ok ? response.json() : undefined;
}

/** Sends a request about the account and gives the message to show if it was refused. */
export async function authRequest(path: string, body: object = {}): Promise<{ ok: boolean; message: string; code?: string }> {
  const response = await fetch(`/api/v1/auth/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = await response?.json().catch(() => null);
  return { ok: response?.ok ?? false, message: data?.message ?? (response?.ok ? "" : "Something went wrong. Please try again."), code: data?.error?.code };
}
