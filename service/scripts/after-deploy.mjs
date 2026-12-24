// After a deploy: the page answers, and a check has run since. Usage: node scripts/after-deploy.mjs <address>
const site = process.argv[2]
const started = Date.now()
const deadline = started + 4 * 60_000

for (;;) {
  try {
    const [health, page] = await Promise.all(
      ['/api/health', '/'].map((path) => fetch(site + path, { signal: AbortSignal.timeout(10_000) }))
    )
    const { ok, secondsSinceCheck, version } = await health.json()
    const checkedAt = Date.now() - secondsSinceCheck * 1_000
    if (ok && page.ok && checkedAt > started) {
      console.log(`${site} answers, version ${version}, last check ${secondsSinceCheck} seconds ago`)
      break
    }
    console.log(`waiting: healthy ${ok}, page ${page.status}, last check ${secondsSinceCheck} seconds ago`)
  } catch (error) {
    console.log(`waiting: ${error.message}`)
  }
  if (Date.now() > deadline) {
    console.error(`${site} did not run a check within 4 minutes of the deploy`)
    process.exit(1)
  }
  await new Promise((resolve) => setTimeout(resolve, 10_000))
}
