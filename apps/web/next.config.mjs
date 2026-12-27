import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false,
  poweredByHeader: false,
  headers: async () => [{
    source: "/:path*",
    headers: [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ...(process.env.NODE_ENV === "production" ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }] : []),
    ],
  }],
  // Straight to the API: a live connection would keep a function running for as
  // long as the page is open, and functions do not accept large uploads.
  rewrites: async () => ({
    beforeFiles: process.env.JOBPILOT_API_URL
      ? ["/api/v1/events", "/api/v1/resumes"].map((source) => ({ source, destination: `${process.env.JOBPILOT_API_URL.replace(/\/+$/, "")}${source}` }))
      : [],
  }),
  turbopack: {
    root: path.resolve(__dirname, "../../"),
  },
};

export default nextConfig;
