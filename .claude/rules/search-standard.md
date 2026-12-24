---
paths:
  - "app/**/{layout,page,head,robots,sitemap,manifest,opengraph-image}.*"
  - "src/app/**/{layout,page,head,robots,sitemap,manifest,opengraph-image}.*"
  - "src/pages/**/*.{astro,md,mdx}"
  - "src/layouts/**"
  - "src/content/**"
  - "**/*{seo,metadata,schema,jsonld,json-ld,structured-data}*.{ts,tsx,astro,json}"
  - "public/robots.txt"
  - "satellite.config.json"
  - "site.config.*"
---

# Search and AI visibility standard (portable)

- Every public site follows the hub repo's `docs/standards/SEARCH_STANDARD.md` for its type (loyalty home,
  restaurant brand site, company site, shop, Club page or campaign); `docs/standards/SEARCH_INDEXING.md` there
  decides whether it is indexed at all. Staff tools and member apps stay out of search.
- Chubby Club and Chubby Group are separate companies: no `sameAs`, `parentOrganization`, `subOrganization`,
  `memberOf` or `brand` link between them in JSON-LD, and no copy calls one the parent, owner or subsidiary of the other.
- No other restaurant's name or a city in big titles, taglines, meta descriptions or banners. A site's own name is
  its own: a brand site's title names the brand, a Club page about one restaurant names it. A city may appear only
  in the `<title>` of a real restaurant location page (D-3069). Cities and addresses stay in page content and location
  pages; no page for a city without a restaurant.
- Control Station's Search appearance scores every live site against it nightly; fix its gaps there.
