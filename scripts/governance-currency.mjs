#!/usr/bin/env node
/** Read the reviewed minimum and report currency without credentials or PR calls. */
import { readFileSync, appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseAdoptedVersion, parsePublicPolicy, assessCurrency } from './lib/governance-currency.mjs'

export async function fetchPublicPolicy(url, fetcher = fetch) {
  const target = new URL(url)
  if (target.protocol !== 'https:' || target.username || target.password || target.hash)
    throw new Error('Governance policy requires an HTTPS URL without credentials or a fragment')
  const response = await fetcher(target, { signal: AbortSignal.timeout(20_000), redirect: 'error' })
  if (!response.ok || !response.body) throw new Error('Governance policy is unavailable')
  // Bound unexpected proxy/error responses before parsing or reporting anything.
  const chunks = [],
    reader = response.body.getReader()
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 1_048_576) throw new Error('Governance policy response is too large')
      chunks.push(Buffer.from(value))
    }
    return parsePublicPolicy(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function currencyCommand(args, output = process.stdout, env = process.env) {
  if (args.length !== 3 || !['--policy-url', '--policy-file'].includes(args[1]))
    throw new Error('Usage: governance-currency.mjs ROOT --policy-url HTTPS_URL | --policy-file PUBLIC_POLICY_JSON')
  const [root, option, source] = args
  const adopted = parseAdoptedVersion(readFileSync(join(resolve(root), 'governance/ADOPTED_VERSION'), 'utf8'))
  const policy =
    option === '--policy-url'
      ? await fetchPublicPolicy(source)
      : parsePublicPolicy(JSON.parse(readFileSync(resolve(source), 'utf8')))
  const result = assessCurrency(adopted, policy)
  if (env.GITHUB_OUTPUT)
    appendFileSync(
      env.GITHUB_OUTPUT,
      `adopted=${result.adopted}\nminimum=${result.minimum}\ncompliant=${result.status === 'compliant'}\nneeds_bump=${result.status === 'upgrade-required'}\n`
    )
  output.write(
    `Governance currency: ${result.status}; adopted v${result.adopted}, required minimum v${result.minimum}.\n`
  )
  return result.status === 'compliant' ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = await currencyCommand(process.argv.slice(2))
  } catch {
    // Do not echo arbitrary remote bodies, file paths or credentials from errors.
    console.error('Governance currency: unavailable or invalid input; compliance was not established.')
    process.exitCode = 2
  }
}
