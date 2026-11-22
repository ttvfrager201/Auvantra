import type { Metadata } from "next";
import { siteUrl } from "@/lib/seo";
import "./globals.css";
import "./dashboard/motion.css";
import "./premium.css";
import "./workspace-design.css";
import "./studio.css";
import "./dashboard/agentos.css";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
export const metadata: Metadata = {
  title: {
    default: "Auvuntra | Your workforce, in sync",
    template: "%s | Auvuntra",
  },
  ...(siteUrl ? { metadataBase: new URL(siteUrl) } : {}),
  manifest: "/site.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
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
      <body className={`${GeistSans.variable} ${GeistMono.variable}`}>
        {children}
      </body>
    </html>
  );
}
