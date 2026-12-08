import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "JobPilot - Career Application & Automation System",
  description: "Direct ATS application pipeline and career profile vault.",
  icons: {
    icon: "/favicon.ico",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full bg-[#F5F5F7] text-[#1D1D1F]">
      <body className="min-h-full flex flex-col bg-[#F5F5F7] text-[#1D1D1F] font-sans antialiased selection:bg-[#0071E3]/20 selection:text-[#0071E3]">
        {children}
      </body>
    </html>
  );
}
