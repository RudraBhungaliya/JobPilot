import pino, { type Logger as PinoLogger } from "pino";

import { getEnv } from "../../config/env.js";

const SECRET_KEY_PATTERN =
  /(API_KEY|SECRET|TOKEN|api[_-]?key|secret|token|password|passwd|pwd|authorization|cookie|auth|jwt|private[_-]?key|session)/i;

function redactValue(value: unknown): unknown {
  if (typeof value === "string") {
    return "<redacted>";
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return "<redacted>";
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(redactValue);
  }
  if (typeof value === "object") {
    return redactObject(value as Record<string, unknown>);
  }
  return String(value);
}

/** The properties of an error are not enumerable, so copying it field by field would lose what went wrong. */
function describeError(error: Error): Record<string, unknown> {
  const { code, cause } = error as Error & { code?: unknown };
  return {
    type: error.name,
    message: error.message,
    stack: error.stack,
    ...(typeof code === "string" || typeof code === "number" ? { code } : {}),
    ...(cause instanceof Error ? { cause: { type: cause.name, message: cause.message } } : {}),
  };
}

function redactObject(obj: Record<string, unknown>): Record<string, unknown> {
  if (obj instanceof Error) return describeError(obj);
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      result[key] = redactValue(value);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      result[key] = redactObject(value as Record<string, unknown>);
    } else if (Array.isArray(value)) {
      result[key] = value.map((item) =>
        item && typeof item === "object"
          ? redactObject(item as Record<string, unknown>)
          : item
      );
    } else {
      result[key] = value;
    }
  }
  return result;
}

const env = getEnv();

const isProduction = env.NODE_ENV === "production";

const loggerInstance: PinoLogger = pino({
  level: isProduction ? "info" : "debug",
  formatters: {
    level: (label) => ({ level: label }),
    log: (object) => redactObject(object as Record<string, unknown>),
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  base: undefined,
  // Errors are described before they get here.
  serializers: { err: (err) => err },
});

export type LogLevel = "debug" | "info" | "warn" | "error";

class Logger {
  private inner: PinoLogger = loggerInstance;

  debug(messageOrMeta: string | Record<string, unknown> | unknown, metaOrMessage?: unknown): void {
    if (typeof messageOrMeta === "string") {
      if (metaOrMessage === undefined) this.inner.debug(messageOrMeta);
      else this.inner.debug(metaOrMessage as object, messageOrMeta);
    } else {
      const msg = typeof metaOrMessage === "string" ? metaOrMessage : "";
      this.inner.debug(messageOrMeta as object, msg);
    }
  }

  info(messageOrMeta: string | Record<string, unknown> | unknown, metaOrMessage?: unknown): void {
    if (typeof messageOrMeta === "string") {
      if (metaOrMessage === undefined) this.inner.info(messageOrMeta);
      else this.inner.info(metaOrMessage as object, messageOrMeta);
    } else {
      const msg = typeof metaOrMessage === "string" ? metaOrMessage : "";
      this.inner.info(messageOrMeta as object, msg);
    }
  }

  warn(messageOrMeta: string | Record<string, unknown> | unknown, metaOrMessage?: unknown): void {
    if (typeof messageOrMeta === "string") {
      if (metaOrMessage === undefined) this.inner.warn(messageOrMeta);
      else this.inner.warn(metaOrMessage as object, messageOrMeta);
    } else {
      const msg = typeof metaOrMessage === "string" ? metaOrMessage : "";
      this.inner.warn(messageOrMeta as object, msg);
    }
  }

  error(messageOrMeta: string | Record<string, unknown> | unknown, metaOrMessage?: unknown): void {
    if (typeof messageOrMeta === "string") {
      if (metaOrMessage === undefined) this.inner.error(messageOrMeta);
      else this.inner.error(metaOrMessage as object, messageOrMeta);
    } else {
      const msg = typeof metaOrMessage === "string" ? metaOrMessage : "";
      this.inner.error(messageOrMeta as object, msg);
    }
  }

  child(bindings: Record<string, unknown>): Logger {
    const child = new Logger();
    child.inner = this.inner.child(redactObject(bindings));
    return child;
  }
}

export default new Logger();

export { redactObject, redactValue, SECRET_KEY_PATTERN };
