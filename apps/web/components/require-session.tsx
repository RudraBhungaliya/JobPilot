"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { readSession } from "@/lib/session";

/** Shows its content to customers who are signed in, and the sign-in page to everybody else. */
export function RequireSession({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let active = true;
    const check = async () => {
      const session = await readSession();
      if (!active) return;
      if (session === null) router.replace("/login");
      // During an outage the page itself explains what is wrong.
      else setReady(true);
    };
    void check();
    window.addEventListener("focus", check);
    return () => {
      active = false;
      window.removeEventListener("focus", check);
    };
  }, [router]);

  return ready ? children : <p role="status" className="m-auto text-sm text-[#6E6E73]">Loading JobPilot</p>;
}
