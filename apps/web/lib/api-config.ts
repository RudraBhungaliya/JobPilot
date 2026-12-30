/** Where the API runs, or null when a deployment does not say. Read on the server only, on every request. */
export function getBackendApiUrl(): string | null {
  const url = process.env.JOBPILOT_API_URL || process.env.BACKEND_API_URL
    || (process.env.VERCEL ? "" : "http://127.0.0.1:8000");
  if (!url.trim()) return null;
  // "api.example.com" is a common way to enter it.
  return (/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`).replace(/\/+$/, "");
}
