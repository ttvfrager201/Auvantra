import type { Metadata } from "next";

export const brand = "Auvuntra";
export const supportEmail =
  process.env.PUBLIC_CONTACT_EMAIL || "support@auvantra.com";
// Set this independently of APP_URL: APP_URL is also used by preview/auth deployments.
const configuredOrigin = process.env.SITE_URL || "https://www.auvantra.com";
function productionOrigin(): string {
  const url = new URL(configuredOrigin);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    /(^localhost$|\.localhost$|\.github\.dev$|\.vercel\.app$|\.invalid$)/.test(
      url.hostname,
    )
  ) {
    throw new Error(
      "SITE_URL must be the verified HTTPS production origin, without a path, credentials, query, or fragment.",
    );
  }
  return url.origin;
}
export const siteUrl = productionOrigin();
export const publicPages = [
  ["/", "Home"],
  ["/about", "About"],
  ["/features", "Features"],
  ["/integrations", "Integrations"],
  ["/pricing", "Pricing"],
  ["/contact", "Contact"],
  ["/billing-policy", "Usage & work credits"],
] as const;
export function marketingMetadata(
  path: string,
  title: string,
  description: string,
): Metadata {
  return {
    title: { absolute: title },
    description,
    ...(siteUrl
      ? { alternates: { canonical: new URL(path, siteUrl).href } }
      : {}),
    robots: { index: true, follow: true },
    openGraph: {
      type: "website",
      siteName: brand,
      title,
      description,
      ...(siteUrl
        ? {
            url: new URL(path, siteUrl).href,
            images: [
              {
                url: `${siteUrl}/android-chrome-512x512.png`,
                width: 512,
                height: 512,
                alt: `${brand} logo`,
              },
            ],
          }
        : {}),
    },
    twitter: {
      card: "summary",
      title,
      description,
      ...(siteUrl
        ? {
            images: [
              {
                url: `${siteUrl}/android-chrome-512x512.png`,
                alt: `${brand} logo`,
              },
            ],
          }
        : {}),
    },
  };
}
export const privateMetadata: Metadata = {
  robots: { index: false, follow: false },
};
