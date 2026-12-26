"use client";

import { useEffect, useRef, useState } from "react";
import { ServerOff } from "lucide-react";

type Status = "ok" | "server" | "database";

async function readStatus(): Promise<Status> {
  const response = await fetch("/api/v1/health", { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (response?.ok) return "ok";
  return response?.status === 503 ? "database" : "server";
}

const MESSAGES = {
  database: { title: "The database is not running", action: "Start PostgreSQL. On a Mac with Homebrew:", command: "brew services start postgresql@16" },
  server: { title: "The JobPilot server is not reachable", action: "Start it from the project folder:", command: "pnpm dev:server" },
};

/** Explains an outage while it lasts, and loads everything again once it is over. */
export function ServerStatus({ onRecovered }: { onRecovered: () => void }) {
  const [status, setStatus] = useState<Status>("ok");
  const recovered = useRef(onRecovered);
  useEffect(() => {
    recovered.current = onRecovered;
  });

  useEffect(() => {
    let active = true;
    let previous: Status = "ok";
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const current = await readStatus();
      if (!active) return;
      if (current === "ok" && previous !== "ok") recovered.current();
      previous = current;
      setStatus(current);
      timer = setTimeout(check, current === "ok" ? 15_000 : 3_000);
    };
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);

  if (status === "ok") return null;
  const { title, action, command } = MESSAGES[status];
  return (
    <div role="alert" className="flex items-start gap-3 border-b border-[#FF3B30]/25 bg-[#FFF1F0] px-6 py-3 text-xs text-[#1D1D1F]">
      <ServerOff className="mt-0.5 h-4 w-4 shrink-0 text-[#D70015]" />
      <p>
        <span className="font-semibold">{process.env.NODE_ENV === "development" ? title : "JobPilot is having a problem"}, so nothing can be loaded or saved.</span>{" "}
        {process.env.NODE_ENV === "development" && <>{action} <code className="rounded bg-white px-1.5 py-0.5 font-mono">{command}</code>{" "}</>}
        This page continues by itself.
      </p>
    </div>
  );
}
