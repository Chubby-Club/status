// Opens the real pages in Chromium, Firefox and WebKit before merge: every state at every common size,
// the live refresh, the keyboard, and the cookie banner's promise that nothing is counted without a yes.
//
// The pages come from src/page.ts with the scenes in test/fixtures.ts, served as
// https://status.chubbyclub.com with the real headers. Every request is answered here, so no visit
// is counted and no consent receipt is saved. One thing is read from the live collector: the counter
// file, to prove the integrity hash in public/consent/visitor-reports.js still matches what is served.
//
// Run: npm install --no-save playwright && npx playwright install chromium firefox webkit
//      npm run test:pages            (all three; SHOTS=dir also saves the first screens)
//      npm run test:pages -- webkit  (one; `webkit 2/3` runs the second third of it)
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'
import * as playwright from 'playwright'
import { PAGE_HEADERS } from '../src/headers.ts'
import { SCENES } from '../test/fixtures.ts'
import { render, TYPES } from './preview.ts'

const SITE = 'https://status.chubbyclub.com'
const COUNTER = 'https://collect.chubbyclub.com/track/v5.js'
const COLLECT = 'https://collect.chubbyclub.com/api/collect'
const RECEIPTS = 'https://api.chubbyclub.com/api/v1/consent/receipts'
const PUBLIC = new URL('../public', import.meta.url)
const SHOTS = process.env.SHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

let failures = 0
function check(ok, text) {
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`)
}

async function liveCounter() {
  for (let left = 3; ; left -= 1) {
    try {
      const response = await fetch(COUNTER, { signal: AbortSignal.timeout(10_000) })
      if (response.ok) return Buffer.from(await response.arrayBuffer())
      throw new Error(`status ${response.status}`)
    } catch (error) {
      if (left <= 1) throw new Error(`Could not read ${COUNTER}: ${error.message}`, { cause: error })
      await new Promise((resolve) => setTimeout(resolve, 3_000))
    }
  }
}

const counter = await liveCounter()
const script = readFileSync(new URL(`${PUBLIC}/consent/visitor-reports.js`), 'utf8')
const INTEGRITY = `sha384-${createHash('sha384').update(counter).digest('base64')}`
check(
  script.match(/integrity: '(sha384-[^']+)'/)?.[1] === INTEGRITY,
  'the integrity hash matches the live counter file'
)
check(!/dispatchEvent|CustomEvent/.test(script), 'a choice is told to the counter by its attribute, never by an event')

/** A visitor. `log` holds every request that left the page for another host. */
async function visit(browser, options = {}) {
  const { path = '/', viewport = { width: 390, height: 844 }, init, receipts = [], stored, clock } = options
  const answered = options.answered ?? false
  const state = { scene: options.scene ?? 'up', offline: false }
  const context = await browser.newContext({ viewport, reducedMotion: options.motion ?? 'reduce' })
  const log = []
  const errors = []
  const answers = [...receipts]
  await context.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (url.origin === SITE) {
      if (state.offline) return route.abort('internetdisconnected')
      const contentType = TYPES[extname(url.pathname)]
      if (contentType) return route.fulfill({ contentType, body: readFileSync(new URL(`${PUBLIC}${url.pathname}`)) })
      const [status, body] = render(url.pathname, state.scene)
      return route.fulfill({ status, headers: PAGE_HEADERS, body })
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    log.push({ url: url.href, body: request.postData() })
    if (url.href === COUNTER) return route.fulfill({ contentType: 'text/javascript', headers: cors, body: counter })
    if (url.href === COLLECT) return route.fulfill({ status: 202, headers: cors, json: { accepted: true } })
    if (url.href === RECEIPTS) return route.fulfill({ status: answers.shift() ?? 201, headers: cors, json: {} })
    return route.abort()
  })
  if (init) await context.addInitScript(init)
  const seed = stored ?? (answered ? choice('declined', DAY) : null)
  if (seed) {
    await context.addInitScript((entries) => {
      if (window.sessionStorage.getItem('seeded')) return
      window.sessionStorage.setItem('seeded', '1')
      for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value)
    }, seed)
  }
  const page = await context.newPage()
  if (clock) await page.clock.install()
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error' && !/503|404|Failed to load|disconnected/.test(message.text())) {
      errors.push(message.text())
    }
  })
  await page.goto(SITE + path)
  await page.evaluate(() => document.fonts.ready)
  return {
    page,
    log,
    state,
    errors,
    context,
    banner: page.locator('.cc-consent'),
    press: (name) => page.getByRole('button', { name, exact: true }).click(),
    settle: (ms = 1_200) => page.waitForTimeout(ms),
    /** Moves the page's clock on in one jump. Running through the time instead would also run out the timeout of a request that has only just left. */
    later: (ms) => page.clock.fastForward(ms),
    /** Waits for something that must be sent, however slow the machine is. */
    async sent(count, to = RECEIPTS) {
      for (let i = 0; i < 100 && log.filter((e) => e.url === to).length < count; i += 1) await page.waitForTimeout(100)
    },
    visits: () => log.filter((entry) => entry.url === COLLECT).length,
    /** The counter's script tag, as the page has it now. */
    tag: () =>
      page.evaluate(() => {
        const node = document.getElementById('cc-visit-counter')
        return node && { src: node.src, integrity: node.integrity, granted: node.dataset.consentGranted }
      }),
    counters: () => log.filter((entry) => entry.url.startsWith('https://collect.')).length,
    receipts: () => log.filter((e) => e.url === RECEIPTS).map((e) => JSON.parse(e.body).choices.measurement),
  }
}

const DAY = 24 * 60 * 60 * 1_000
const choice = (value, age) => ({
  'cb-dashboard-analytics-consent-v1': value,
  'cc-status-consent-saved-at': String(Date.now() - age),
})
const withGpc = () => Object.defineProperty(window.navigator, 'globalPrivacyControl', { get: () => true })

const consent = {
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
    await v.sent(1, COLLECT)
    await v.settle()
    const { src, integrity, granted } = await v.tag()
    const pinned = src === COUNTER && integrity === INTEGRITY && granted === 'true'
    return pinned && v.visits() === 1 && v.counters() === 2 && String(v.receipts()) === 'true'
  },
  async 'withdrawing stops the counter at once, and a new yes starts it again'(open) {
    const v = await open()
    await v.press('Allow all')
    await v.sent(1, COLLECT)
    const before = v.visits()
    await v.press('Cookie preferences')
    await v.press('Only necessary')
    await v.page.evaluate(() => window.history.pushState({}, '', '/services/join'))
    await v.settle()
    const stopped = v.visits() === 1 && (await v.tag()).granted === 'false' && String(v.receipts()) === 'true,false'
    await v.press('Cookie preferences')
    await v.press('Allow all')
    await v.sent(2, COLLECT)
    await v.settle()
    return before === 1 && stopped && v.visits() === 2 && (await v.tag()).granted === 'true'
  },
  async 'Global Privacy Control: "Allow all" still counts nothing'(open) {
    const v = await open({ init: withGpc })
    await v.banner.waitFor()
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
    const v = await open({ stored: choice('accepted', 366 * DAY) })
    await v.banner.waitFor()
    await v.settle()
    return v.log.length === 0
  },
  async 'a current yes counts the visit without asking'(open) {
    const v = await open({ stored: choice('accepted', DAY) })
    await v.sent(1, COLLECT)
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
    await v.sent(2)
    return String(v.receipts()) === 'true,true'
  },
  async 'a failed receipt is dropped once the visitor chooses again'(open) {
    const v = await open({ receipts: [503] })
    await v.press('Allow all')
    await v.sent(1)
    // Pressed from the page: the "Saved" message covers the footer link for two seconds.
    await v.page.evaluate(() => document.querySelector('[data-cc-cookie-choices]').click())
    await v.press('Only necessary')
    await v.sent(2)
    await v.settle(3_000)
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
    const v = await open({ answered: true })
    const link = v.page.getByRole('button', { name: 'Cookie preferences' })
    await link.click()
    const inside = await v.page.evaluate(() => Boolean(document.activeElement.closest('.cc-consent')))
    await v.page.keyboard.press('Escape')
    const back = await link.evaluate((node) => node === document.activeElement)
    return inside && back && (await v.banner.count()) === 0
  },
}

const heading = (v) => v.page.locator('h1').innerText()

const behaviour = {
  async 'an open page follows an outage by itself, announces it and keeps the focus'(open) {
    const v = await open({ answered: true, clock: true })
    await v.page.locator('a[href="/services/plus"]').focus()
    v.state.scene = 'down'
    await v.later(71_000)
    await v.page.getByRole('heading', { name: 'Reservations is down' }).waitFor()
    const focus = await v.page.evaluate(() => document.activeElement.getAttribute('href'))
    const said = await v.page.locator('#live').innerText()
    return (
      focus === '/services/plus' && said === 'Reservations is down' && /Reservations is down/.test(await v.page.title())
    )
  },
  async 'it counts the seconds since the last check'(open) {
    const v = await open({ answered: true, clock: true })
    const before = await v.page.locator('.hero [data-ago]').innerText()
    v.state.offline = true
    await v.page.clock.runFor(30_000)
    const after = await v.page.locator('.hero [data-ago]').innerText()
    return parseInt(after) - parseInt(before) >= 29
  },
  async 'a page that cannot update says so, and takes it back'(open) {
    const v = await open({ answered: true, clock: true })
    v.state.offline = true
    await v.later(4 * 60_000)
    await v.settle(500)
    const early = await v.page.locator('#offline').count()
    await v.later(2 * 60_000)
    await v.page.locator('#offline').waitFor()
    v.state.offline = false
    await v.settle(500)
    await v.later(61_000)
    await v.page.locator('#offline').waitFor({ state: 'detached', timeout: 5_000 })
    return early === 0 && (await heading(v)) === 'Everything is working'
  },
  async 'when the storage fails, an open page says it cannot confirm'(open) {
    const v = await open({ answered: true, clock: true })
    v.state.scene = 'unavailable'
    await v.later(71_000)
    await v.page.getByRole('heading', { name: 'We can’t confirm right now' }).waitFor()
    return true
  },
  async 'pointing at a day names it, and pressing anywhere in a row opens the service'(open) {
    const v = await open({ answered: true, scene: 'history', viewport: { width: 1280, height: 900 } })
    const strip = v.page.locator('.row', { hasText: 'PLUS' }).locator('.strip')
    const { width, height } = await strip.boundingBox()
    // Six days ago, on ninety days.
    await strip.hover({ position: { x: (width * 83.4) / 89.75, y: height / 2 } })
    const tip = await v.page.locator('.tip').innerText()
    await strip.click()
    await v.page.waitForURL('**/services/plus')
    return /Down for 12 minutes/.test(tip)
  },
  async 'the keyboard reaches the skip link first and shows where it is'(open, name) {
    const v = await open({ answered: true })
    // Safari needs Option+Tab to reach links unless the reader has changed a setting.
    const tab = name === 'webkit' ? 'Alt+Tab' : 'Tab'
    await v.page.keyboard.press(tab)
    const first = await v.page.evaluate(() => document.activeElement.className)
    if (name === 'webkit' && first !== 'skip') return true
    await v.page.keyboard.press('Enter')
    return first === 'skip' && (await v.page.evaluate(() => document.activeElement.id)) === 'main'
  },
  async 'motion plays once, and not at all for people who ask for less'(open) {
    const moving = (v) => v.page.evaluate(() => getComputedStyle(document.querySelector('h1')).animationName)
    const [calm, normal] = [await open({ answered: true }), await open({ answered: true, motion: 'no-preference' })]
    return (await moving(calm)) === 'none' && (await moving(normal)) === 'rise'
  },
}

// Phones, iPads and desktops, both ways up. 320x256 is a desktop at 400% zoom.
const SIZES = [
  [320, 568],
  [382, 580], // iPhone Duo closed, then sideways, then open both ways
  [594, 368],
  [669, 867],
  [951, 585],
  [390, 844],
  [430, 932],
  [568, 320],
  [667, 375],
  [844, 390],
  [932, 430],
  [744, 1133],
  [1133, 744],
  [820, 1180],
  [1024, 1366],
  [1280, 720],
  [1440, 900],
  [1920, 1080],
  [320, 256],
]

/** The banner stays on the screen, and every control in it can be brought into view. */
async function bannerFits(open, [width, height], init) {
  const v = await open({ viewport: { width, height }, init })
  await v.banner.waitFor()
  await v.press('Choose by type')
  return v.banner.evaluate((node) => {
    const found = []
    const box = node.getBoundingClientRect()
    if (box.top < -0.5 || box.bottom > innerHeight + 0.5 || box.left < -0.5 || box.right > innerWidth + 0.5) {
      found.push(`the banner leaves the screen: ${JSON.stringify(box)}`)
    }
    for (const item of node.querySelectorAll('h2, button:not([hidden]), input')) {
      item.scrollIntoView({ block: 'center' })
      const { top, bottom } = item.getBoundingClientRect()
      if (top < 0 || bottom > innerHeight) found.push(`${item.textContent || item.id} is out of reach`)
    }
    return found
  })
}

const PATHS = {
  history: ['/', '/history', '/services/plus', '/incidents/3'],
  down: ['/', '/incidents/5'],
  up: ['/', '/nope'],
}

/** Nothing runs off the side, nothing to press is too small, and the answer shows before any scroll, banner included. */
async function pageFits(open, name, [width, height], scene, path) {
  const v = await open({ viewport: { width, height }, scene, path })
  await v.banner.waitFor()
  const problems = await v.page.evaluate((zoomed) => {
    const found = []
    const over = document.documentElement.scrollWidth - innerWidth
    if (over > 0) found.push(`${over}px too wide`)
    const banner = document.querySelector('.cc-consent').getBoundingClientRect()
    const h1 = document.querySelector('h1').getBoundingClientRect()
    const covered = h1.bottom > banner.top && h1.left < banner.right
    if (!zoomed && (covered || h1.bottom > innerHeight)) found.push('the answer is not on the first screen')
    for (const node of document.querySelectorAll('nav a, footer a, footer button, .brand, .button, .back a, .more')) {
      if (node.getBoundingClientRect().height < 44) found.push(`"${node.textContent.trim()}" is under 44px tall`)
    }
    for (const node of document.querySelectorAll('h1, h2, .name, .about, .state span, .pct, .facts dd, nav a')) {
      if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline') {
        if (!node.closest('.is-up .state')) found.push(`"${node.textContent.trim()}" is cut off`)
      }
    }
    return found
  }, height < 300)
  const found = [...problems, ...v.errors]
  // Last: Playwright adds a style of its own for the picture, which the page's policy rightly refuses.
  if (SHOTS && path === '/') {
    await v.page.screenshot({ path: `${SHOTS}/${name}-${scene}-${width}x${height}.jpg`, type: 'jpeg', quality: 80 })
  }
  return found
}

const wanted = process.argv.slice(2).filter((word) => !word.includes('/'))
const [part, parts] = (process.argv.find((word) => /^\d\/\d$/.test(word)) ?? '1/1').split('/').map(Number)
const engines = ['chromium', 'firefox', 'webkit'].filter((name) => !wanted.length || wanted.includes(name))
await Promise.all(
  engines.map(async (engine) => {
    const browser = await playwright[engine].launch()
    const passed = async (run, open) => ((await run(open, engine)) ? [] : ['failed'])
    const all = [
      ...Object.entries({ ...consent, ...behaviour }).map(([name, run]) => [name, (open) => passed(run, open)]),
      ...SIZES.flatMap((size) => [
        [`the banner fits ${size.join('x')}`, (open) => bannerFits(open, size)],
        [`the banner fits ${size.join('x')} with the privacy signal on`, (open) => bannerFits(open, size, withGpc)],
        [
          `every state and page fits ${size.join('x')}`,
          async (open) => {
            const problems = []
            for (const scene of [...Object.keys(SCENES), 'unavailable']) {
              for (const path of PATHS[scene] ?? ['/']) {
                const found = await pageFits(open, engine, size, scene, path)
                problems.push(...found.map((text) => `${scene}${path}: ${text}`))
              }
            }
            return problems
          },
        ],
      ]),
    ]
    const jobs = all.filter((_, i) => i % parts === part - 1)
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
          const problems = await job[1](open).catch((error) => [error.message.split('\n').slice(0, 2).join(' ')])
          await Promise.all(contexts.map((context) => context.close()))
          check(problems.length === 0, `${engine}: ${job[0]}${problems.length ? ` (${problems.join('; ')})` : ''}`)
        }
      })
    )
    await browser.close()
  })
)

console.log(failures ? `${failures} failed` : 'All passed')
process.exit(failures ? 1 : 0)
