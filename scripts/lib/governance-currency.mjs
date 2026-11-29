/**
 * Shared currency decisions, without filesystem, network or Git side effects.
 * Compliance uses the reviewed minimum. Publication and review are separate
 * upgrade states and can never turn an under-minimum install into compliance.
 */
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid ${label}`)
  return value
}

function version(value, label) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${label}`)
  return value
}

function policy(minimum, source) {
  version(minimum, 'governance minimum')
  if (source !== null) {
    version(source, 'governance source version')
    if (source < minimum) throw new Error('Governance source is below the required minimum')
  }
  return { minimum, source }
}

export function parseAdoptedVersion(text) {
  if (typeof text !== 'string' || !/^[1-9][0-9]*$/.test(text.trim())) throw new Error('Invalid ADOPTED_VERSION')
  return version(Number(text.trim()), 'ADOPTED_VERSION')
}

export function parsePublicPolicy(value) {
  object(value, 'public governance policy')
  return policy(
    value.governance_version,
    Object.hasOwn(value, 'governance_source_version') ? value.governance_source_version : null
  )
}

export function parseReleasePolicy(value) {
  object(value, 'published governance policy')
  if (value.schema !== 1) throw new Error('Unsupported published governance policy schema')
  return policy(value.minimum_required_version, value.source_version)
}

export function assessCurrency(adopted, input) {
  version(adopted, 'ADOPTED_VERSION')
  object(input, 'governance policy')
  const { minimum, source } = policy(input.minimum, input.source ?? null)
  return { status: adopted >= minimum ? 'compliant' : 'upgrade-required', adopted, minimum, source }
}

export function planUpgrade({ currency, published, pendingVersion = null, projectManaged = false }) {
  object(currency, 'currency assessment')
  const expected = assessCurrency(currency.adopted, currency)
  if (currency.status !== expected.status) throw new Error('Currency assessment is inconsistent')
  if (typeof projectManaged !== 'boolean') throw new Error('Invalid project ownership declaration')
  if (pendingVersion !== null) version(pendingVersion, 'pending upgrade version')
  if (published !== undefined) version(published, 'published governance version')
  const result = (status) => ({ status, compliance: expected.status })
  if (expected.status === 'compliant') return result('current')
  // A reviewed upgrade already in flight does not require a second private clone.
  // Its presence remains unrelated to the required PR compliance result.
  if (pendingVersion !== null && pendingVersion >= expected.minimum) return result('review-pending')
  version(published, 'published governance version')
  if (published < expected.minimum) return result('publication-required')
  if (projectManaged) return result('project-adoption-required')
  return { ...result('update-available'), target: published }
}
