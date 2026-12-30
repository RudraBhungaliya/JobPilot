/** Where the API runs. Read on the server only. */
export function getBackendApiUrl(): string {
  const url = process.env.JOBPILOT_API_URL || process.env.BACKEND_API_URL || process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000";
  return url.replace(/\/+$/, "");
}
