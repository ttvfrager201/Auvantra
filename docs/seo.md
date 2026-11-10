# Auvuntra SEO release guide

## Confirm identity and domain

The existing project spells the brand “Auvantra”; the requested public marketing name is “Auvuntra”. Marketing pages and the manifest now use Auvuntra. Existing account UI, billing identifiers and operational keys are preserved. Confirm the official brand spelling before launch. No registered legal name was supplied, so none was invented. Organization JSON-LD uses the requested public brand without a fabricated legalName or company history.

The owner confirmed `https://www.auvantra.com/` as the canonical production URL. The default SITE_URL is therefore `https://www.auvantra.com`, independent of local APP_URL (which points to Codespaces). The owner also confirmed `support@auvantra.com` as the public support inbox.

Verify this origin in hosting custom-domain settings, confirm DNS points to the intended deployment, and configure permanent redirects from alternate www/apex hosts at the hosting provider. The optional SITE_URL override must be a production HTTPS origin without a path, query or fragment. Run `npm run seo:validate`, then `npm run build` and redeploy. Metadata is generated at build time, so changing the variable only at runtime is insufficient. Keep previews behind hosting access controls.

Contact and Organization JSON-LD use `support@auvantra.com` by default. PUBLIC_CONTACT_EMAIL can override this address; rebuild after changing it.

## Implementation

Home, About, Features, Integrations, Pricing, Contact and Billing Policy have unique metadata and explicit index/follow directives. Each receives an absolute canonical and social URLs using the confirmed production origin. Existing valid favicon assets and the 512px brand icon are reused. The homepage emits Organization and WebSite JSON-LD. The sitemap includes only the seven public pages, without fake modification dates.

Account/internal layouts carry noindex metadata. Dashboard, admin, design previews, APIs, onboarding, auth, integration callbacks and unsubscribe URLs are excluded from the sitemap. Robots rules are crawler instructions, not security; existing authentication checks remain unchanged.

## Verify the live deployment

- Run `npm run test:seo` and `npm run seo:validate` before release.
- Fetch `/robots.txt` and `/sitemap.xml` on the canonical host. Confirm seven public URLs use the correct origin and return 200 without login.
- Inspect initial public-page HTML for a unique title, description, one absolute self-canonical, social metadata and index/follow. Verify favicon and JSON-LD logo URLs return images.
- Check header/footer links and keyboard navigation on mobile and desktop. Confirm private pages still require authentication.
- Validate the homepage with Google's Rich Results Test and Schema Markup Validator. Use Search Console URL Inspection → Test Live URL to check Google's access and rendered content.

## Google Search Console

1. Open https://search.google.com/search-console and add a Domain property for the verified domain. Add the exact DNS TXT verification record Google supplies at your DNS provider. Alternatively choose a URL-prefix property for the exact HTTPS origin and use a verification method offered there.
2. In Sitemaps, submit the canonical URL ending in `/sitemap.xml`. Monitor processing and Page indexing for exclusions or canonical mismatches.
3. In URL Inspection, inspect the canonical homepage, select Test Live URL, then Request indexing when eligible. Repeat for the important new marketing pages.
4. Monitor branded queries after Google recrawls. Submission and requests do not guarantee indexing, ranking, or a particular search appearance. Google generates sitelinks automatically; the descriptive pages and internal links support discovery, but no setting or schema can force sitelinks.

Official guidance:

- https://developers.google.com/search/docs/appearance/sitelinks
- https://developers.google.com/search/docs/appearance/structured-data/organization
- https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap
- https://support.google.com/webmasters/answer/9008080
- https://developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl
