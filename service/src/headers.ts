/** Only what the page itself needs: its own files, the visit counter and the consent receipt. */
const POLICY = [
  "default-src 'none'",
  "script-src 'self' https://collect.chubbyclub.com",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self' https://collect.chubbyclub.com https://api.chubbyclub.com",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

/** `no-transform` keeps Cloudflare from adding its own analytics script to the page. */
export const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  'content-security-policy': POLICY,
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-robots-tag': 'noindex, nofollow',
}
