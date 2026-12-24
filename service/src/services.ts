/** One service the page watches. `url` must answer 200 when it works. */
export interface Service {
  slug: string
  name: string
  about: string
  url: string
  group: 'members' | 'partners'
}

export const GROUPS = [
  { id: 'members', title: 'For members' },
  { id: 'partners', title: 'For partners and staff' },
] as const

/**
 * The watched services, in the order the page shows them. A slug is part of the public address and
 * of the stored history, so it never changes; the ones here are the old Upptime slugs.
 */
export const SERVICES: readonly Service[] = [
  {
    slug: 'chubby-club',
    name: 'Chubby Club',
    about: 'The main website',
    url: 'https://chubbyclub.com/',
    group: 'members',
  },
  {
    slug: 'join',
    name: 'Join',
    about: 'New memberships',
    url: 'https://join.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'sign-in-service',
    name: 'Sign-in',
    about: 'Signing in to every site',
    url: 'https://id.chubbyclub.com/.well-known/openid-configuration',
    group: 'members',
  },
  {
    slug: 'member-profile',
    name: 'My account',
    about: 'Member profile and points',
    url: 'https://my.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'reservations',
    name: 'Reservations',
    about: 'Table booking',
    url: 'https://reserve.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'plus',
    name: 'PLUS',
    about: 'The annual membership',
    url: 'https://plus.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'promotions',
    name: 'Promotions',
    about: 'Member offers',
    url: 'https://promo.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'attend',
    name: 'Events',
    about: 'Club events and RSVPs',
    url: 'https://attend.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'verification',
    name: 'Verification',
    about: 'Student and other eligibility',
    url: 'https://verify.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'create',
    name: 'Creators Circle',
    about: 'Creator applications',
    url: 'https://create.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'thank-you',
    name: 'Thank you',
    about: 'Thank-you pages',
    url: 'https://ty.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'legal',
    name: 'Legal',
    about: 'Terms and privacy',
    url: 'https://legal.chubbyclub.com/api/health',
    group: 'members',
  },
  {
    slug: 'partners',
    name: 'Partners',
    about: 'The partner portal',
    url: 'https://partner.chubbyclub.com/api/health',
    group: 'partners',
  },
  {
    slug: 'partner-api',
    name: 'Partner API',
    about: 'Data for partner systems',
    url: 'https://api.chubbyclub.com/',
    group: 'partners',
  },
  {
    slug: 'hub',
    name: 'Hub',
    about: 'Accounts, points and staff tools',
    url: 'https://a5.chubbyclub.com/api/health',
    group: 'partners',
  },
]
