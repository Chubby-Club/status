/**
 * CLUB-5411 — a repository's Prettier adoption state, shared by the hub's adoption report and the
 * starter's installer, CI format check and format-adopt script.
 *
 *   not installed — the governance pack's format policy is absent;
 *   installed     — the policy, config and scripts are present; CI reports the format without failing;
 *   enforced      — package.json pins `prettier` exactly in devDependencies and records
 *                   `"governance": { "format": "enforced" }`; CI fails on unformatted code.
 */
export const FORMAT_POLICY_PATH = 'scripts/lib/format-policy.json'
export const FORMAT_STATUSES = Object.freeze(['not installed', 'installed', 'enforced'])

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

/** The exact `prettier` devDependency version, or null when it is missing or a range. */
export function pinnedPrettier(packageJson) {
  const version = packageJson?.devDependencies?.prettier
  return typeof version === 'string' && EXACT_VERSION.test(version) ? version : null
}

/** Whether package.json records the adoption: the enforcement flag plus an exact pin. */
export function formatEnforced(packageJson) {
  return packageJson?.governance?.format === 'enforced' && pinnedPrettier(packageJson) !== null
}

/** One of FORMAT_STATUSES. `policyPresent`: the repository has FORMAT_POLICY_PATH. */
export function formatStatus({ policyPresent, packageJson }) {
  if (!policyPresent) return 'not installed'
  return formatEnforced(packageJson) ? 'enforced' : 'installed'
}
