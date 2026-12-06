---
paths:
  - "app/**/*.{ts,tsx}"
  - "lib/**/*.ts"
  - "src/**/*.{ts,tsx,astro}"
  - "scripts/**/*.mjs"
  - "package.json"
---

# The hub is the brain (portable)

> Generic version of the hub's rule; the hub serves the authoritative copy.

Business logic lives once, in the hub. Your app is a client of it: nothing in
your app should be a single-purpose copy of something the hub does or could do
for every app.

1. **Never call a business vendor directly.** Rewards (<PARTNER_NAME>), SMS and voice
   (Twilio), marketing (Iterable, Klaviyo, Resend), payments (Stripe), POS and
   menus (<PARTNER_NAME>), reservations (SevenRooms), places (Yelp) and NFTs
   (<PARTNER_NAME>) are reached only through the hub's platform API. No vendor SDK in
   `package.json`, no vendor API host or credential in your code or env.
2. **Never touch the hub database** (see `hub-contracts`).
3. **Need something the hub cannot do yet?** Ask for it in the hub repo as a
   general capability: one core, one scope named for what it allows
   (`<domain>:<resource>:<action>`, never your app's name), one endpoint any app
   can be granted. Then call it here through the typed client. Do not build a
   local workaround.
4. **Keep shared logic shared.** Phone normalization, tier order, consent and
   similar rules come from the hub or a published platform package, never a
   local copy.

Enforcement: the hub's weekly fleet conformance check runs the `hub-brain` rule
on this repo and files an issue for any direct vendor or hub-database use. Tests,
build config and files this pack installed are not scanned. A case that cannot
move yet is listed in the hub's baseline with its issue until it is fixed.
