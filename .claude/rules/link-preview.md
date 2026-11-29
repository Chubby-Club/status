---
paths:
  - "app/layout.*"
  - "app/page.*"
  - "app/*/layout.*"
  - "app/*/page.*"
  - "app/opengraph-image.*"
  - "app/apple-icon.*"
  - "app/apple-touch-icon.png/route.*"
  - "src/app/layout.*"
  - "src/app/page.*"
  - "src/app/*/layout.*"
  - "src/app/*/page.*"
  - "src/app/opengraph-image.*"
  - "src/app/apple-icon.*"
  - "src/app/apple-touch-icon.png/route.*"
  - "public/apple-touch-icon.png"
  - "satellite.config.json"
---

# Every satellite ships a link-preview card (portable)

> A shared link (iMessage, Slack, WhatsApp, LinkedIn, X) shows the root page's
> image, title and description. A bare grey card is a bug.

The root page's metadata has all four:

1. **og:image**: a 1200×630 PNG from `app/opengraph-image.tsx`, built with
   `clubOgCard(card)` and `clubOgImageOptions()` from `@chubby-club/shell/og`
   and rendered by `ImageResponse` from `next/og`. Export `size`,
   `contentType` and `alt` from the same entry (`CLUB_OG_IMAGE_SIZE`,
   `CLUB_OG_IMAGE_CONTENT_TYPE`, `clubOgImageAlt(card)`). Keep `images` out of
   the layout's `openGraph` and `twitter`, so the file is the one source of
   the image.
2. **A large X card**: `clubMetadata({ …, imageRoute: true })` from
   `@chubby-club/shell/club`, which sets `twitter:card` to
   `summary_large_image`.
3. **A real description**: what the app does today, in plain words. The card's
   `purpose` and the metadata `description` are the same sentence. Never a
   placeholder ("A Chubby Club experience.", "Create Next App") and never a
   description of what the app used to do; update it when the app changes.
4. **An apple-touch-icon**: `clubMetadata` links `/apple-touch-icon.png`; serve
   it from `APPLE_TOUCH_ICON_180` in `@chubby-club/shell/favicon`
   (`app/apple-touch-icon.png/route.ts`).

`packages/shell/README.md` in the platform packages ("Every satellite ships a
link-preview card") has the code to copy.

**Check it live:** fetch the deployed root page as a link-preview bot and
confirm the og:image URL answers 200 with `image/png`, and the page carries
`og:image`, `twitter:card` = `summary_large_image`, `og:description` and the
apple-touch-icon link.

**Enforced by** `scripts/audit-link-preview.mjs`, which `satellite-preflight`
runs. It reads the root layout and page (or under `src/`), and the layout of
every route group on the path to the root page, nested or not, and reports a
missing og:image, large card, description (or the seed placeholder) or
apple-touch-icon. An `image` passed to `clubMetadata` also counts as the
og:image and the large card when its path is served (a `route.*` at that path,
a file in `public/`, or an https URL); an unserved path is reported. It reads
the description, `openGraph.images` and the large card from the metadata only
(`export const metadata` or a `const metadata` named in `export { … }`, the
`generateMetadata` body, `clubMetadata(…)`), plus one hop into a same-file
`const` or function the metadata spreads, passes, calls or names.
A finding fails preflight. The satellite template repository itself keeps the
seed's placeholder description; every satellite made from it must replace it.
The repository is read from `GITHUB_REPOSITORY` in CI and from the `origin`
remote locally, so point a new satellite's `origin` at its own repository, or it
passes locally and fails in CI.
