"use client";

import { useEffect } from "react";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 px-5 text-center">
      <h1 className="text-xl font-bold">This page could not be shown</h1>
      <p role="alert" className="text-sm text-[#6E6E73]">Your saved data is not affected. Please try again.</p>
      <button type="button" onClick={reset} className="rounded-full bg-[#0071E3] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#0077ED]">Try again</button>
    </main>
  );
}
