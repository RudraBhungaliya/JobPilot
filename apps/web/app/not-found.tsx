import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 px-5 text-center">
      <h1 className="text-xl font-bold">This page does not exist</h1>
      <Link href="/" className="text-sm text-[#0071E3] hover:underline">Go to JobPilot</Link>
    </main>
  );
}
