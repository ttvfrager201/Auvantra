# AUVANTRA redesign implementation

Implemented in the existing Next.js application; no deployment or database migration was performed.

## Design system

Forest #233B30, ivory #F7F6F2, white #FFFFFF, charcoal #20241F, sage #829482, and neutral lines #E3E5DF. Geist handles interface and body typography; restrained Georgia display typography appears in the human-benefit closing and authentication composition. Shared application tokens, including a dark palette, are in `src/app/auvantra.css`. Existing functional component selectors are retained to minimize behavioral changes.

The original SVG mark is in `public/auvantra-mark.svg`; favicons and install icons are generated from it. Display branding and public metadata now consistently use AUVANTRA. Backend identifiers, storage keys, events, and provider configuration keep their existing names.

## Route coverage

- `/`: new asymmetric hero, transparent human photograph, sequential notification entrance, problem narrative, interactive scroll-linked task demonstration, team roles, workflows, permissions, onboarding steps, actual plan prices, FAQ, and final CTA.
- `/about`: editorial two-column introduction and reading layout.
- `/features`, `/integrations`: product introductions and structured feature/permission explanations.
- `/pricing`: all four existing plans, sourced from PLAN_LIMITS. No prices or entitlements changed. Removed the unsupported "Most popular" claim.
- `/contact`: support-first layout; actual configured support email and account guidance retained.
- `/billing-policy`: focused long-form usage guide; dynamic work-credit policy retained.
- `/login`, `/signup`: split editorial composition, password visibility, Google sign-in, confirmation, validation, and existing magic-link recovery preserved.
- `/onboarding`: shared visual identity, progress, business-name requirement, errors, signout, and existing provisioning retained.
- `/integrations/complete`: branded connection-return state; authenticated opener verification behavior retained.
- `/dashboard`, `/dashboard/chat`, `/dashboard/agents`, `/dashboard/agents/[id]`, `/dashboard/workflows`, `/dashboard/integrations`, `/dashboard/settings`, `/dashboard/billing`: shared shell and page styles updated. Overview now places real operational counts and attention items ahead of task entry. Workflows/jobs, permissions, CRUD, conversation tools, billing, settings, and integrations retain their existing components and calls.
- `/admin/billing`: financial view shares tokens; denied access now renders useful guidance before any financial query, while the existing administrator check and API authorization remain unchanged.
- `/design/[[...section]]`: existing demonstration pages share new materials and branding. Their existing isolated demo state is retained; it is not connected to production data. The footer explicitly identifies a design preview.
- Added branded root error and missing-page states. Existing dashboard loading/error components inherit the shared materials.

No separate customer, analytics, security-settings, privacy, or terms routes existed. No unsupported product features or legal policies were invented.

## Preserved systems

Supabase identity, organization membership, row-level permissions, onboarding, callbacks, password validation, magic links, and Google authentication. Employee operations and tool assignments. Gemini/Mastra chat and job orchestration. Composio catalog and account connections. Workflow schedules, triggers, approvals, and activity. Stripe plan, checkout, subscription, invoice, and usage code. No API handlers, schemas, subscription calculations, secrets, or integrations were replaced with mock data.

Changes beyond presentation: mobile navigation locks background scrolling while open; failed summary loads no longer display a false all-clear; administrator denial has a readable presentation.

## Motion and responsive behavior

CSS-only sequential navigation/headline/copy/portrait/CTA/notification entrances. The hero settles without looping. One IntersectionObserver updates the brief/prepare/review demonstration during ordinary scrolling; on mobile, the preview uses direct button selection. No scroll interception. Existing application transitions are retained, with short insertion animation for actual activity. Global reduced-motion rules disable long motion. Mobile menu uses native disclosure semantics; existing application drawer focus management is preserved.

No animation package or other dependency was added. Homepage remains server-rendered except for the small interactive example. Authentication photograph is lazy-loaded; hero uses responsive Next Image sizing and preload.

## Image provenance

Built-in imagegen, original generation for this project. Final asset: `public/images/auvantra-owner.webp`, 1024 x 1536, 247,770 bytes, verified RGBA/alpha. The generated source remains in the generator output directory. No competitor photography used.

Prompt:

> Use case: photorealistic-natural. Create a premium editorial photographic cutout for the AUVANTRA business software website hero. One confident female small business owner about 35 with natural wavy dark brown shoulder length hair, warm olive skin with realistic texture, wearing an elegant pale oatmeal knit short-sleeve top and dark forest tailored trousers. Standing naturally, three-quarter portrait framed from head to upper thighs, entire head hair arms and hands inside frame. Looking down at a smartphone held naturally in both hands at mid torso, quietly smiling with authentic relaxed happiness, not an exaggerated corporate grin. Soft natural directional daylight, realistic anatomy and fingers, high-end lifestyle campaign photography. Subject slightly angled toward image left. Genuinely transparent alpha background, no scenery, no rectangle, no checkerboard, no lettering, no logos, no props except smartphone. Fine clean natural hair edges. Save project-ready image.

## Verification and limits

- `npm run typecheck`: passed during implementation. Production build also runs TypeScript.
- `node scripts/check-dashboard-ui.mjs`: 20 checks passed (seven sections for owner and member, profile, workflow editor, sign-in, sign-up, loading, error). The image adapter now removes Next-only props rather than passing them as invalid HTML attributes.
- `npm run seo:validate`: passed.
- HTTP checks: 10 public/auth pages, 12 internal link destinations, 6 assets/metadata endpoints, and 8 authentication/authorization gates; zero failures after administrator permission-state repair. Next streaming redirects are checked in the response body, not mistaken for successful authenticated renders.
- All ten existing design-preview routes returned HTTP 200.
- Core palette contrast: body 14.56:1, muted text 5.80:1, primary button 12.07:1, sidebar text 8.10:1, dark muted text 9.25:1. These are token checks, not a full WCAG audit.
- Build initially stopped on the installed Next.js security notice; retry compiled and completed. Next.js still reports a vulnerability warning for the existing version. Dependencies were not upgraded as part of the visual redesign.
- Desktop/browser interaction was stopped at the user's request. No completed browser screenshots, viewport rendering audit, keyboard interaction audit, animation inspection, or Lighthouse measurement can be claimed.
- Live signed-in CRUD, OAuth consent, email delivery, onboarding provisioning, and payment/subscription mutations were not exercised. Existing business logic is retained, but production end-to-end validation is still needed.
