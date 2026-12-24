// TEMPORARY (req-31495, CLUB-12031). Never merge.
// Live status site, real browsers, fresh contexts. The consent receipt to the hub is stubbed.
import { chromium, webkit } from 'playwright'

const SITE = 'https://status.chubbyclub.com/'
let failed = false
const verdict = (ok, text) => {
  if (!ok) failed = true
  console.log(`${ok ? 'PASS' : 'FAIL'} ${text}`)
}

for (const type of [chromium, webkit]) {
  const browser = await type.launch()
  for (const choice of ['Only necessary', 'Allow all']) {
    const name = `${type.name()} ${browser.version()} / ${choice}`
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const log = []
    let phase = 'before'
    const watched = (url) => /collect\.chubbyclub\.com|rokunana\.club/.test(url)
    context.on('request', (r) => watched(r.url()) && log.push({ phase, kind: 'request', method: r.method(), url: r.url() }))
    context.on('response', (r) => watched(r.url()) && log.push({ phase, kind: 'response', method: r.request().method(), url: r.url(), status: r.status() }))
    context.on('requestfailed', (r) => watched(r.url()) && log.push({ phase, kind: 'failed', url: r.url(), error: r.failure()?.errorText }))
    await context.route('https://api.chubbyclub.com/**', (route) => {
      log.push({ phase, kind: 'receipt stubbed', method: route.request().method() })
      return route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
        contentType: 'application/json',
        body: '{}',
      })
    })
    const page = await context.newPage()
    const errors = []
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(SITE, { waitUntil: 'load' })
    const signals = await page.evaluate(() => ({ gpc: navigator.globalPrivacyControl ?? null, dnt: navigator.doNotTrack }))
    console.log(`\n== ${name} signals ${JSON.stringify(signals)}`)
    const button = page.getByRole('button', { name: choice, exact: true })
    await button.waitFor()
    await page.waitForTimeout(6000)
    phase = 'after'
    await button.click()
    await page.waitForTimeout(8000)
    log.forEach((entry) => console.log(JSON.stringify(entry)))
    errors.forEach((text) => console.log(`console error: ${text}`))

    const net = log.filter((e) => e.kind !== 'receipt stubbed')
    verdict(!net.some((e) => e.phase === 'before'), `${name}: nothing sent before a choice`)
    verdict(!net.some((e) => /rokunana/.test(e.url)), `${name}: no request to the old host`)
    if (choice === 'Only necessary') {
      verdict(net.length === 0, `${name}: nothing sent after the choice`)
    } else {
      const script = net.filter((e) => e.kind === 'response' && e.url.endsWith('/track/v1.js'))
      const posts = net.filter((e) => e.kind === 'request' && e.method === 'POST' && e.url === 'https://collect.chubbyclub.com/api/collect')
      const answers = net.filter((e) => e.kind === 'response' && e.method === 'POST' && e.url === 'https://collect.chubbyclub.com/api/collect')
      verdict(script.length === 1 && script[0].status === 200, `${name}: v1.js loaded, status ${script.map((e) => e.status)}`)
      verdict(!errors.some((t) => /integrity/i.test(t)), `${name}: no integrity error`)
      verdict(posts.length === 1, `${name}: ${posts.length} POST to /api/collect`)
      verdict(answers.length === 1 && answers[0].status >= 200 && answers[0].status < 300, `${name}: collect status ${answers.map((e) => e.status)}`)
    }
    await context.close()
  }
  await browser.close()
}
process.exit(failed ? 1 : 0)
