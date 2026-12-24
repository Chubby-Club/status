// Checks the cookie banner and visit counter of status.chubbyclub.com before merge (CLUB-12200).
//
// The real scripts, styles and fonts from assets/ run in Chromium, Firefox and WebKit on a small stand-in page
// served as https://status.chubbyclub.com. Every request is answered here, so no visit is counted
// and no consent receipt is saved. One thing is read from the live collector: the counter file, to
// prove the integrity hash in assets/consent/visitor-reports.js still matches what is served.
//
// Run: npm install --no-save playwright && npx playwright install chromium firefox webkit
//      node scripts/consent-check.mjs
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { chromium, firefox, webkit } from 'playwright'

const SITE = 'https://status.chubbyclub.com/'
const COUNTER = 'https://collect.chubbyclub.com/track/v1.js'
const COLLECT = 'https://collect.chubbyclub.com/api/collect'
const RECEIPTS = 'https://api.chubbyclub.com/api/v1/consent/receipts'
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const SCRIPT = read('assets/consent/visitor-reports.js')
const STYLES = read('assets/consent/visitor-reports.css')
// The parts of Upptime's page that assets/brand/status.css restyles, with the theme's own rules for
// them (@upptime/status-page 1.17.0), which load after ours.
const THEME = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/brand/status.css"><style>
body{margin:0;font:16px/1.5 sans-serif}.container{max-width:800px;margin:0 auto;padding:0 2rem;box-sizing:border-box}
nav.s{padding:0 1em;margin-bottom:2rem;white-space:nowrap;overflow-x:auto}nav .container.s{display:flex;
justify-content:space-between;align-items:center}ul.s{margin:0;padding:0;display:flex;list-style:none}
a.s{padding:1.5rem 2rem;display:block}.logo.s{display:flex;align-items:center;padding:.5rem 0;font-weight:bold;
margin-right:2rem}.logo.s img.s{height:3rem;margin-right:1rem}.f{display:flex;justify-content:space-between;
flex-wrap:wrap}.r.s input.s{display:none}.r.s label.s{margin-left:1rem}</style></head><body><div id="sapper">
<nav class="s"><div class="container s"><div class="s"><a class="logo s" href="/"><img class="s" alt="" width="48"
src="data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw=="><div class="s">Chubby Club Status</div></a></div>
<ul class="s"><li><a class="s" href="/">Chubby Club</a></li></ul></div></nav>
<main class="container"><header class="s"><h1>Live status</h1><p class="s lead">Every
Chubby Club site, checked every 5 minutes.</p></header><article class="up">✅ &nbsp; All sites are up</article><div class="f"><h2>Live Status</h2><form class="f r s"><div><input class="s" type="radio" name="d"
id="day"><label class="s" for="day">24h</label></div><div><input class="s" type="radio" name="d" id="week" checked><label
class="s" for="week">7d</label></div></form></div></main></div></body></html>`
const TYPES = { css: 'text/css', svg: 'image/svg+xml', jpg: 'image/jpeg', woff2: 'font/woff2' }
const PAGE = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width">
<title>Status</title><link rel="stylesheet" href="/brand/status.css"><script src="/consent/visitor-reports.js"></script></head>
<body style="margin:0"><div id="sapper"><h1>Status</h1><a href="https://chubbyclub.com/">Chubby Club</a>
<div style="height:2000px"></div></div></body></html>`

let failures = 0
function check(ok, text) {
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`)
}

async function liveCounter() {
  for (let left = 3; ; left -= 1) {
    try {
      const response = await fetch(COUNTER, { signal: AbortSignal.timeout(10000) })
      if (response.ok) return Buffer.from(await response.arrayBuffer())
      throw new Error(`status ${response.status}`)
    } catch (error) {
      if (left <= 1) throw new Error(`Could not read ${COUNTER}: ${error.message}`, { cause: error })
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
  }
}

const counter = await liveCounter()
const pin = SCRIPT.match(/integrity: '(sha384-[^']+)'/)?.[1]
check(
  pin === `sha384-${createHash('sha384').update(counter).digest('base64')}`,
  'the integrity hash matches the live counter file'
)

// The deploy keeps a concurrency group no other workflow uses: GitHub holds one waiting run per
// group, so a shared one let an Uptime CI run cancel a waiting deploy (CLUB-12031).
const groups = Object.fromEntries(
  readdirSync(new URL('../.github/workflows/', import.meta.url)).map((name) => [
    name,
    [...read(`.github/workflows/${name}`).matchAll(/^\s+group:\s*(.+?)\s*$/gm)].map((match) => match[1]),
  ])
)
const deploy = groups['site.yml']
check(
  deploy.length === 1 &&
    !Object.entries(groups).some(([name, used]) => name !== 'site.yml' && used.includes(deploy[0])),
  'the site deploy has a concurrency group of its own'
)

// Upptime's build follows a /path in a link or image and writes a folder of that name, which then
// stops the copy of assets/ and the deploy with it. So the page's own files take full addresses.
const own = [...read('.upptimerc.yml').matchAll(/^ {2}(?:logoUrl|faviconSvg|favicon|themeUrl): (.+)$/gm)]
check(
  own.length === 4 &&
    own.every(
      ([, url]) => url.startsWith(SITE) && existsSync(new URL(`../assets/${url.slice(SITE.length)}`, import.meta.url))
    ),
  'the look, logo and icons have full addresses, and the files exist'
)

/** A fresh visitor. `log` holds every request that left the page for another host. */
async function visit(browser, { viewport = { width: 390, height: 844 }, init, receipts = [], stored } = {}) {
  const context = await browser.newContext({ viewport })
  const log = []
  const answers = [...receipts]
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = request.url()
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (url === `${SITE}consent/visitor-reports.js`)
      return route.fulfill({ contentType: 'text/javascript', body: SCRIPT })
    if (url === `${SITE}consent/visitor-reports.css`) return route.fulfill({ contentType: 'text/css', body: STYLES })
    if (url.startsWith(`${SITE}brand/`)) {
      const file = new URL(`../assets/${url.slice(SITE.length)}`, import.meta.url)
      return route.fulfill({ contentType: TYPES[url.split('.').pop()], body: readFileSync(file) })
    }
    if (url === `${SITE}theme`) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: THEME })
    if (url.startsWith(SITE)) return route.fulfill({ contentType: 'text/html', body: PAGE })
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    log.push({ url, method: request.method(), body: request.postData() })
    if (url === COUNTER) return route.fulfill({ contentType: 'text/javascript', headers: cors, body: counter })
    if (url === COLLECT) return route.fulfill({ status: 202, headers: cors, json: { accepted: true } })
    if (url === RECEIPTS) return route.fulfill({ status: answers.shift() ?? 201, headers: cors, json: {} })
    return route.abort()
  })
  if (init) await context.addInitScript(init)
  if (stored) {
    await context.addInitScript((entries) => {
      if (window.sessionStorage.getItem('seeded')) return
      window.sessionStorage.setItem('seeded', '1')
      for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value)
    }, stored)
  }
  const page = await context.newPage()
  await page.goto(SITE)
  return {
    page,
    log,
    context,
    banner: page.locator('.cc-consent'),
    press: (name) => page.getByRole('button', { name, exact: true }).click(),
    settle: (ms = 1200) => page.waitForTimeout(ms),
    visits: () => log.filter((entry) => entry.url === COLLECT).length,
    counters: () => log.filter((entry) => entry.url.startsWith('https://collect.')).length,
    receipts: () =>
      log.filter((entry) => entry.url === RECEIPTS).map((entry) => JSON.parse(entry.body).choices.measurement),
  }
}

const withGpc = () => Object.defineProperty(window.navigator, 'globalPrivacyControl', { get: () => true })
const DAY = 24 * 60 * 60 * 1000
const accepted = (age) => ({
  'cb-dashboard-analytics-consent-v1': 'accepted',
  'cc-status-consent-saved-at': String(Date.now() - age),
})

const scenarios = {
  async 'nothing is sent before a choice'(open) {
    const v = await open()
    await v.banner.waitFor()
    await v.settle()
    return v.log.length === 0
  },
  async '"Only necessary" counts nothing, saves a no and is not asked again'(open) {
    const v = await open()
    await v.press('Only necessary')
    await v.settle()
    await v.page.reload()
    await v.settle()
    return v.counters() === 0 && String(v.receipts()) === 'false' && (await v.banner.count()) === 0
  },
  async '"Allow all" loads the pinned counter and counts one visit'(open) {
    const v = await open()
    await v.press('Allow all')
    await v.settle()
    return v.visits() === 1 && v.counters() === 2 && String(v.receipts()) === 'true'
  },
  async 'withdrawing stops the counter at once'(open) {
    const v = await open()
    await v.press('Allow all')
    await v.settle()
    const before = v.visits()
    await v.press('Cookie preferences')
    await v.press('Only necessary')
    await v.page.evaluate(() => window.history.pushState({}, '', '/history/join'))
    await v.settle()
    return before === 1 && v.visits() === 1 && String(v.receipts()) === 'true,false'
  },
  async 'Global Privacy Control: "Allow all" still counts nothing'(open) {
    const v = await open({ init: withGpc })
    const notice = await v.page.getByText('Opt-out request honored.').isVisible()
    await v.press('Allow all')
    await v.settle()
    return notice && v.visits() === 0
  },
  async 'Do Not Track: "Allow all" still counts nothing'(open) {
    const v = await open({ init: () => Object.defineProperty(window.navigator, 'doNotTrack', { get: () => '1' }) })
    await v.press('Allow all')
    await v.settle()
    return v.visits() === 0
  },
  async 'a yes older than a year is asked again and counts nothing'(open) {
    const v = await open({ stored: accepted(366 * DAY) })
    await v.banner.waitFor()
    await v.settle()
    return v.log.length === 0
  },
  async 'a current yes counts the visit without asking'(open) {
    const v = await open({ stored: accepted(DAY) })
    await v.settle()
    return v.visits() === 1 && (await v.banner.count()) === 0
  },
  async 'blocked storage: nothing is counted and nothing claims to be saved'(open) {
    const init = () =>
      Object.defineProperty(window, 'localStorage', {
        get: () => {
          throw new Error('blocked')
        },
      })
    const results = []
    for (const name of ['Allow all', 'Only necessary']) {
      const v = await open({ init })
      await v.press(name)
      results.push((await v.page.locator('.cc-consent-live').textContent()) === '')
      await v.settle()
      results.push(v.log.length === 0, (await v.banner.count()) === 0)
    }
    return results.every(Boolean)
  },
  async 'a failed receipt is sent again'(open) {
    const v = await open({ receipts: [503] })
    await v.press('Allow all')
    await v.settle(3000)
    return String(v.receipts()) === 'true,true'
  },
  async 'a failed receipt is dropped once the visitor chooses again'(open) {
    const v = await open({ receipts: [503] })
    await v.press('Allow all')
    await v.settle(300)
    // Pressed from the page: the "Saved" message covers the footer link for two seconds.
    await v.page.evaluate(() => document.querySelector('[data-cc-cookie-choices]').click())
    await v.press('Only necessary')
    await v.settle(3000)
    return String(v.receipts()) === 'true,false'
  },
  async 'the two answers look the same, and nothing is ticked for the visitor'(open) {
    const v = await open()
    await v.banner.waitFor()
    return v.page.evaluate(() => {
      const [a, b] = [...document.querySelectorAll('.cc-consent-actions button')].map((button) => {
        const { width, height } = button.getBoundingClientRect()
        const { color, backgroundColor, fontWeight } = getComputedStyle(button)
        return [Math.round(width), Math.round(height), color, backgroundColor, fontWeight].join()
      })
      return a === b && !document.getElementById('cc-consent-measurement').checked
    })
  },
  async 'reopened from the footer: focus moves in, and Escape gives it back'(open) {
    const v = await open({ stored: { ...accepted(DAY), 'cb-dashboard-analytics-consent-v1': 'declined' } })
    const link = v.page.getByRole('button', { name: 'Cookie preferences' })
    await link.click()
    const inside = await v.page.evaluate(() => Boolean(document.activeElement.closest('.cc-consent')))
    await v.page.keyboard.press('Escape')
    const back = await link.evaluate((node) => node === document.activeElement)
    return inside && back && (await v.banner.count()) === 0
  },
  async 'the menu fits a 320 screen, and the period buttons take touch and the keyboard'(open) {
    const v = await open({ viewport: { width: 320, height: 568 } })
    await v.page.goto(`${SITE}theme`)
    const fitted = await v.page.evaluate(() => {
      const label = document.querySelector('label[for="week"]').getBoundingClientRect()
      return document.documentElement.scrollWidth <= window.innerWidth && label.height >= 44
    })
    await v.page.locator('#week').focus()
    await v.page.keyboard.press('ArrowLeft')
    const ring = await v.page.evaluate(
      () => window.getComputedStyle(document.querySelector('label[for="day"]')).outlineStyle
    )
    return fitted && ring === 'solid' && (await v.page.locator('#day').isChecked())
  },
  async 'on a phone on its side the answer ends 125px down, and starts at the left edge'(open) {
    const v = await open({ viewport: { width: 667, height: 300 } })
    await v.page.goto(`${SITE}theme`)
    await v.page.evaluate(() => document.fonts.ready)
    await v.settle(800)
    const [bottom, indent] = await v.page.evaluate(() => {
      const answer = document.querySelector('article.up')
      const words = answer.lastChild
      const letter = document.createRange()
      letter.setStart(words, words.data.indexOf('All'))
      letter.setEnd(words, words.data.indexOf('All') + 1)
      const box = answer.getBoundingClientRect()
      return [box.bottom, letter.getBoundingClientRect().left - box.left]
    })
    return bottom <= 125 && Math.abs(indent) <= 3
  },
}

// Phones, iPads and desktops, both ways up. The last one is a desktop at 400% zoom.
const SIZES = [
  [320, 568],
  [382, 580], // iPhone Duo closed, then sideways, then open both ways
  [594, 368],
  [669, 867],
  [951, 585],
  [390, 844],
  [430, 932],
  [568, 320],
  [667, 300],
  [667, 375],
  [844, 390],
  [932, 430],
  [744, 1133],
  [1133, 744],
  [1024, 1366],
  [1440, 900],
  [320, 256],
]

/** The banner stays on the screen, and every control in it can be brought into view. */
async function fits(open, [width, height], init) {
  const v = await open({ viewport: { width, height }, init })
  await v.banner.waitFor()
  await v.settle(400)
  const tall = await v.banner.evaluate((node) => node.offsetHeight)
  await v.press('Choose by type')
  const problems = await v.banner.evaluate((node) => {
    const found = []
    const box = node.getBoundingClientRect()
    if (box.top < 0 || box.bottom > window.innerHeight || box.left < 0 || box.right > window.innerWidth)
      found.push('the banner leaves the screen')
    for (const item of node.querySelectorAll('h2, button:not([hidden]), input')) {
      item.scrollIntoView({ block: 'center' })
      const { top, bottom } = item.getBoundingClientRect()
      if (top < 0 || bottom > window.innerHeight) found.push(`${item.textContent || item.id} is out of reach`)
    }
    return found
  })
  // On a phone on its side the page's answer ends 125px down (assets/brand/status.css).
  if (width >= 560 && height <= 480 && height - tall < 125) problems.push(`it covers the answer, ${tall}px tall`)
  return problems
}

await Promise.all(
  [chromium, firefox, webkit].map(async (type) => {
    const browser = await type.launch()
    const jobs = [
      ...Object.entries(scenarios).map(([name, run]) => [name, async (open) => ((await run(open)) ? [] : ['failed'])]),
      ...SIZES.flatMap((size) => [
        [`the banner fits ${size.join('x')}`, (open) => fits(open, size)],
        [`the banner fits ${size.join('x')} with the privacy signal on`, (open) => fits(open, size, withGpc)],
      ]),
    ]
    // Four at a time keeps the timings honest on a small runner.
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let job = jobs.shift(); job; job = jobs.shift()) {
          const contexts = []
          const open = async (options) => {
            const v = await visit(browser, options)
            contexts.push(v.context)
            return v
          }
          const problems = await job[1](open).catch((error) => [error.message.split('\n')[0]])
          await Promise.all(contexts.map((context) => context.close()))
          check(problems.length === 0, `${type.name()}: ${job[0]}${problems.length ? ` (${problems.join('; ')})` : ''}`)
        }
      })
    )
    await browser.close()
  })
)

console.log(failures ? `${failures} failed` : 'All passed')
process.exit(failures ? 1 : 0)
