// After a deploy: the new version answers, and a check has run since. Wrangler writes what it deployed to
// the file in WRANGLER_OUTPUT_FILE_PATH. Usage: node scripts/after-deploy.mjs <address>
import { readFileSync } from 'node:fs'

const site = process.argv[2]
const lines = readFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, 'utf8').trim().split('\n')
const deployed = lines.map((line) => JSON.parse(line)).findLast((entry) => entry.type === 'deploy').version_id
const started = Date.now()
const deadline = started + 4 * 60_000

for (;;) {
  try {
    const [health, page] = await Promise.all(
      ['/api/health', '/'].map((path) => fetch(site + path, { signal: AbortSignal.timeout(10_000) }))
    )
    const { ok, secondsSinceCheck, version } = await health.json()
    const checkedAt = Date.now() - secondsSinceCheck * 1_000
    if (ok && page.ok && version === deployed && checkedAt > started) {
      console.log(`${site} answers, version ${version}, last check ${secondsSinceCheck} seconds ago`)
      break
    }
    console.log(
      `waiting: version ${version}, healthy ${ok}, page ${page.status}, last check ${secondsSinceCheck} seconds ago`
    )
  } catch (error) {
    console.log(`waiting: ${error.message}`)
  }
  if (Date.now() > deadline) {
    console.error(`${site} did not run a check within 4 minutes of the deploy`)
    process.exit(1)
  }
  await new Promise((resolve) => setTimeout(resolve, 10_000))
}
