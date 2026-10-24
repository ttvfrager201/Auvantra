import type { Metadata } from "next";
import "./globals.css";
import "./premium.css";
import {GeistSans} from "geist/font/sans";
import {GeistMono} from "geist/font/mono";
export const metadata: Metadata = {
  title: "AgentOS · Your workforce, in sync",
  description:
    "A workspace for supervising your AI workforce, reviewing actions, and turning inquiries into bookings.",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className={`${GeistSans.variable} ${GeistMono.variable}`}>{children}</body>
    </html>
  );
}
