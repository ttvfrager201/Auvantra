import type { MetadataRoute } from "next";
import { publicPages, siteUrl } from "@/lib/seo";
export default function sitemap(): MetadataRoute.Sitemap {
  // An explicit allowlist prevents new private routes leaking into discovery.
  // No timestamps: build time is not evidence of a content modification.
  return siteUrl
    ? publicPages.map(([path]) => ({ url: new URL(path, siteUrl).href }))
    : [];
}
