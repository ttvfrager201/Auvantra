import { siteUrl, publicPages, supportEmail } from "../src/lib/seo";
console.log(`Canonical origin: ${siteUrl}`);
console.log(`Sitemap: ${siteUrl}/sitemap.xml`);
console.log(`Public routes: ${publicPages.map(([path]) => path).join(", ")}`);
console.log(`Public support email: ${supportEmail}`);
