import type { NextConfig } from "next";
const config: NextConfig = {
  poweredByHeader: false,
  output: process.env.BUILD_STANDALONE === "true" ? "standalone" : undefined,
  outputFileTracingExcludes: {
    "*": [
      ".env*",
      ".data/**/*",
      ".git/**/*",
      "tests/**/*",
      "test-results/**/*",
      "docs/**/*",
      "supabase/**/*",
      "node_modules/@supabase/cli-*/**/*",
    ],
  },
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
      {
        source: "/api/:path*",
        headers: [{ key: "Cache-Control", value: "private, no-store" }],
      },
    ];
  },
};
export default config;
