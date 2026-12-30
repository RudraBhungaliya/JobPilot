import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  PORT: z
    .string()
    .default("8000")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(65535)),

  DATABASE_URL: z.string().default("postgresql://postgres:postgres@localhost:5432/jobpilot?schema=public"),

  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().default("7d"),

  BCRYPT_ROUNDS: z
    .string()
    .default("10")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(4).max(20)),

  BROWSER_POOL_MAX: z
    .string()
    .default("4")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(32)),

  QUEUE_CONCURRENCY: z
    .string()
    .default("2")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(32)),

  APPLY_RATE_PER_HOUR_PER_COMPANY: z
    .string()
    .default("3")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(1000)),

  APPLY_MIN_DELAY_MS: z
    .string()
    .default("4000")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(0).max(60 * 60 * 1000)),

  APPLY_MAX_DELAY_MS: z
    .string()
    .default("15000")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(0).max(60 * 60 * 1000)),

  /** New applications one candidate can queue per day, across every loop. */
  MAX_DAILY_QUEUE: z
    .string()
    .default("10")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(100)),

  /** Lowest match score, out of 100, that may be queued. */
  MIN_QUEUE_MATCH_SCORE: z
    .string()
    .default("70")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(0).max(100)),

  HEADLESS: z
    .enum(["new", "true", "false"])
    .default("new"),

  /** Shows the employer's page inside JobPilot instead of in a window. Always on in production. */
  REMOTE_BROWSER: z
    .string()
    .default("false")
    .transform((v) => v === "true" || v === "1"),

  /** Candidates who can have such a page open at the same time. Each needs a browser. */
  REMOTE_BROWSER_MAX: z
    .string()
    .default("5")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(100)),

  /** Where sign-in windows on this computer keep the candidate's sign-ins. Default: ~/.jobpilot/browser */
  BROWSER_PROFILE_DIR: z.string().optional(),

  PROXY_URL: z.string().optional(),

  THEJOBSAPI_KEY: z.string().trim().optional(),
  THEJOBSAPI_USER_ID: z.string().trim().optional(),
  GOOGLE_JOBS_API_KEY: z.string().optional(),

  LLM_PROVIDER: z
    .enum(["gemini", "openai"])
    .default("gemini"),

  GEMINI_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),

  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().optional(),
  CORS_ORIGINS: z.string().optional(),

  ATS_USE_LLM: z
    .string()
    .default("false")
    .transform((v) => v === "true" || v === "1"),

  AGENT_MAX_APPLY_ATTEMPTS: z
    .string()
    .default("3")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(10)),

  AGENT_PAGE_TIMEOUT_MS: z
    .string()
    .default("45000")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1000).max(10 * 60 * 1000)),

  CACHE_TTL_MS: z
    .string()
    .default(String(5 * 60 * 1000))
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1000)),

  RETRY_BASE_MS: z
    .string()
    .default("1000")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(0).max(60000)),

  RETRY_MAX_MS: z
    .string()
    .default("30000")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(0).max(300000)),

  RETRY_MULTIPLIER: z
    .string()
    .default("2")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(10)),

  SHUTDOWN_TIMEOUT_S: z
    .string()
    .default("30")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(5).max(300)),

  SCHEDULER_CRON: z.string().default("0 2 * * *"),

  APPLY_MAX_ATTEMPTS: z
    .string()
    .default("3")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(10)),

  REQUIRE_SUBMISSION_APPROVAL: z
    .string()
    .default("true")
    .transform((v) => v === "true" || v === "1"),


  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z
    .string()
    .default("587")
    .transform((v) => Number(v))
    .pipe(z.number().int().min(1).max(65535)),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  EMAIL_FROM: z.string().optional(),

  GEMINI_MODEL: z.string().default("gemini-1.5-flash"),
  OPENAI_MODEL: z.string().default("gpt-4o-mini"),

  JWT_ACCESS_SECRET: z.string().optional(),
}).superRefine((config, ctx) => {
  if (config.NODE_ENV === "production" && !process.env.CI && (
    config.DATABASE_URL.includes("localhost") ||
    config.DATABASE_URL.includes("user:password") ||
    config.DATABASE_URL === "postgresql://postgres:postgres@localhost:5432/jobpilot?schema=public"
  )) {
    ctx.addIssue({ code: "custom", path: ["DATABASE_URL"], message: "Set a reachable production PostgreSQL DATABASE_URL." });
  }
  if (config.NODE_ENV === "production" && ["jobpilot-super-secret-jwt-key-2026", "replace-with-a-secure-random-secret-key-at-least-32-chars"].includes(config.JWT_SECRET)) {
    ctx.addIssue({ code: "custom", path: ["JWT_SECRET"], message: "Set a unique JWT_SECRET in production." });
  }
  const smtp = config.SMTP_HOST && config.SMTP_USER && config.SMTP_PASS;
  const resend = config.RESEND_API_KEY && (config.RESEND_FROM_EMAIL || config.EMAIL_FROM);
  if (config.NODE_ENV === "production" && !process.env.CI && !smtp && !resend) {
    ctx.addIssue({ code: "custom", path: ["RESEND_FROM_EMAIL"], message: "Configure email (SMTP_*, or RESEND_API_KEY with RESEND_FROM_EMAIL). Customers confirm their address and reset passwords by email." });
  }
  if (config.NODE_ENV === "production" && !process.env.CI && !process.env.WEB_URL?.startsWith("https://")) {
    ctx.addIssue({ code: "custom", path: ["WEB_URL"], message: "Set WEB_URL to the public https:// address. Links in emails open it." });
  }
  if (config.NODE_ENV === "production" && !config.CORS_ORIGINS?.trim()) {
    ctx.addIssue({ code: "custom", path: ["CORS_ORIGINS"], message: "Set the allowed browser origins in CORS_ORIGINS for production." });
  }
});

export type EnvConfig = z.infer<typeof EnvSchema>;

let cached: EnvConfig | null = null;

export function getEnv(): EnvConfig {
  if (cached) return cached;
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((i) => `  • ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${missing}`);
  }
  cached = parsed.data;
  return cached;
}

export function resetEnvCacheForTesting(): void {
  cached = null;
}
