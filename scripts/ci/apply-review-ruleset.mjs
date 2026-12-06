#!/usr/bin/env node
/**
 * apply-review-ruleset.mjs — idempotent create/update of the CLUB-1016
 * review ruleset: 1 code-owner approval, admins team exempt.
 *
 * Admins are `exempt` (CLUB-6297), not `always`: the rule never runs for an
 * admin, so their PR is never shown as review-required and merges on green CI
 * with no second admin. Developer PRs still need one admin code-owner approval.
 *
 * Never sets required_approving_review_count > 0 without the admins team as a
 * bypass actor (GitHub never counts an author's own approval; that combo is a
 * permanent deadlock for admin-authored PRs).
 *
 * Usage:
 *   node scripts/ci/apply-review-ruleset.mjs --repo owner/name
 *   node scripts/ci/apply-review-ruleset.mjs --repo owner/name --checks "ci / lint-build-test,ci / conformance"
 *
 * --checks also creates/normalises the PR+CI ruleset (0 reviews, no bypass,
 * those required status checks, non_fast_forward + deletion).
 *
 * The admins team id is resolved at run time from the repository owner's
 * `admins` team (GET orgs/<owner>/teams/admins); nothing is written when it
 * cannot be resolved.
 */
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const ADMINS_TEAM_SLUG = 'admins'
export const AVIATOR_APP_ID = 27133
export const REVIEW_RULESET_NAME = 'main: code-owner approval (developers; admins bypass)'
export const PR_CI_RULESET_NAME = 'PR + CI required'

export const ADMINS_BYPASS_MODE = 'exempt'

/** A resolved admins team id: a positive integer, or a throw (never a guess). */
export function requireAdminsTeamId(adminsTeamId) {
  if (!Number.isSafeInteger(adminsTeamId) || adminsTeamId <= 0) {
    throw new Error(`cannot resolve the ${ADMINS_TEAM_SLUG} team id; refusing ruleset repair`)
  }
  return adminsTeamId
}

export function adminsBypass(adminsTeamId) {
  return { actor_id: requireAdminsTeamId(adminsTeamId), actor_type: 'Team', bypass_mode: ADMINS_BYPASS_MODE }
}

function isAdminsActor(actor, adminsTeamId) {
  return actor.actor_type === 'Team' && Number(actor.actor_id) === requireAdminsTeamId(adminsTeamId)
}

const PULL_REQUEST_REVIEW = Object.freeze({
  required_approving_review_count: 1,
  dismiss_stale_reviews_on_push: true,
  required_reviewers: [],
  require_code_owner_review: true,
  dismissal_restriction: { enabled: false, allowed_actors: [] },
  require_last_push_approval: false,
  required_review_thread_resolution: false,
  require_extra_approval_for_unattributed_changes: true,
  allowed_merge_methods: ['merge', 'squash', 'rebase'],
})

const PULL_REQUEST_PR_CI = Object.freeze({
  required_approving_review_count: 0,
  dismiss_stale_reviews_on_push: true,
  required_reviewers: [],
  require_code_owner_review: false,
  dismissal_restriction: { enabled: false, allowed_actors: [] },
  require_last_push_approval: false,
  required_review_thread_resolution: false,
  require_extra_approval_for_unattributed_changes: true,
  allowed_merge_methods: ['squash'],
})

export function parseArgs(argv) {
  const out = { repo: null, checks: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--repo') {
      out.repo = argv[++i]
    } else if (arg.startsWith('--repo=')) {
      out.repo = arg.slice('--repo='.length)
    } else if (arg === '--checks') {
      out.checks = argv[++i]
    } else if (arg.startsWith('--checks=')) {
      out.checks = arg.slice('--checks='.length)
    } else if (arg === '--help' || arg === '-h') {
      out.help = true
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  if (out.help) return out
  if (!out.repo || !out.repo.includes('/')) {
    throw new Error('required: --repo owner/name')
  }
  if (out.checks != null) {
    const list = String(out.checks)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (list.length === 0) throw new Error('--checks must list at least one context')
    out.checks = list
  }
  return out
}

export function hasAdminsBypass(ruleset, adminsTeamId) {
  return (ruleset.bypass_actors ?? []).some((a) => isAdminsActor(a, adminsTeamId))
}

export function pullRequestParams(ruleset) {
  const rule = (ruleset.rules ?? []).find((r) => r.type === 'pull_request')
  return rule?.parameters ?? null
}

export function shouldZeroReviewCount(ruleset, adminsTeamId) {
  if (hasAdminsBypass(ruleset, adminsTeamId)) return false
  const params = pullRequestParams(ruleset)
  if (!params) return false
  return (params.required_approving_review_count ?? 0) > 0 || params.require_code_owner_review === true
}

export function reviewRulesetBody(adminsTeamId) {
  return {
    name: REVIEW_RULESET_NAME,
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { exclude: [], include: ['~DEFAULT_BRANCH'] } },
    bypass_actors: [adminsBypass(adminsTeamId)],
    rules: [{ type: 'pull_request', parameters: { ...PULL_REQUEST_REVIEW } }],
  }
}

export function prCiRulesetBody(checks, existing) {
  const previousChecks =
    existing?.rules?.find((r) => r.type === 'required_status_checks')?.parameters?.required_status_checks ?? []
  const byContext = new Map(previousChecks.map((check) => [check.context, check]))
  return {
    name: PR_CI_RULESET_NAME,
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { exclude: [], include: ['~DEFAULT_BRANCH'] } },
    bypass_actors: [],
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      { type: 'pull_request', parameters: { ...PULL_REQUEST_PR_CI } },
      {
        type: 'required_status_checks',
        parameters: {
          do_not_enforce_on_create: false,
          required_status_checks: checks.map((context) => {
            const previous = byContext.get(context)
            return previous && Object.hasOwn(previous, 'integration_id')
              ? { context, integration_id: previous.integration_id }
              : { context }
          }),
          strict_required_status_checks_policy: true,
        },
      },
    ],
  }
}

export function putBodyFromExisting(existing, overrides) {
  return {
    name: overrides.name ?? existing.name,
    target: overrides.target ?? existing.target,
    enforcement: overrides.enforcement ?? existing.enforcement,
    conditions: overrides.conditions ?? existing.conditions,
    rules: overrides.rules ?? existing.rules,
    bypass_actors: overrides.bypass_actors ?? existing.bypass_actors ?? [],
  }
}

export function zeroedPullRequestRules(existing) {
  return (existing.rules ?? []).map((rule) => {
    if (rule.type !== 'pull_request') return rule
    return {
      type: 'pull_request',
      parameters: {
        ...rule.parameters,
        required_approving_review_count: 0,
        require_code_owner_review: false,
      },
    }
  })
}

export function isDefaultBranchRef(ref, defaultBranch) {
  return ref === '~DEFAULT_BRANCH' || (typeof defaultBranch === 'string' && ref === `refs/heads/${defaultBranch}`)
}

export function excludesDefaultBranch(existing, defaultBranch) {
  const exclude = existing.conditions?.ref_name?.exclude
  return Array.isArray(exclude) && exclude.some((ref) => ref === '~ALL' || isDefaultBranchRef(ref, defaultBranch))
}

export function targetsDefaultBranch(existing, defaultBranch) {
  if (existing.target && existing.target !== 'branch') return false
  if (excludesDefaultBranch(existing, defaultBranch)) return false
  const include = existing.conditions?.ref_name?.include
  if (!Array.isArray(include) || include.length === 0) return false
  return include.some((ref) => ref === '~ALL' || isDefaultBranchRef(ref, defaultBranch))
}

function unresolvedDefaultBranchScope(existing, defaultBranch) {
  if (existing.target && existing.target !== 'branch') return false
  if (excludesDefaultBranch(existing, defaultBranch)) return false
  const { include, exclude } = existing.conditions?.ref_name ?? {}
  if (!Array.isArray(include) || include.length === 0) return false
  // GitHub uses Ruby fnmatch, not JavaScript glob semantics. Unknown patterns
  // must not be treated as proof that independent approval rules miss main.
  const unresolved = (ref) =>
    typeof ref !== 'string' ||
    (!['~ALL', '~DEFAULT_BRANCH'].includes(ref) && (!ref.startsWith('refs/heads/') || /[*?[\]\\]/.test(ref)))
  return (
    include.some(unresolved) ||
    (targetsDefaultBranch(existing, defaultBranch) && Array.isArray(exclude) && exclude.some(unresolved))
  )
}

function assertPreservedProtections(existing, checks, defaultBranch) {
  if (existing.name === REVIEW_RULESET_NAME && (existing.rules ?? []).some((rule) => rule.type !== 'pull_request')) {
    throw new Error(
      `refusing mixed-purpose review ruleset ${existing.id}; separate its non-review protections without bypass before repair`
    )
  }
  if (!checks || existing.name !== PR_CI_RULESET_NAME) return
  const supported = new Set(['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks'])
  if ((existing.rules ?? []).some((rule) => !supported.has(rule.type))) {
    throw new Error(`refusing additional protections on CI ruleset ${existing.id}; reconcile separately`)
  }
  const required = (existing.rules ?? [])
    .filter((rule) => rule.type === 'required_status_checks')
    .flatMap((rule) => rule.parameters?.required_status_checks ?? [])
  // A default-only ruleset explicitly excluding the default protects no refs;
  // restoring that disabled scope can use the caller's replacement contexts.
  if (targetsDefaultBranch(existing, defaultBranch) && required.some((check) => !checks.includes(check.context))) {
    throw new Error(`refusing to remove required status checks from ruleset ${existing.id}; reconcile separately`)
  }
}

function hasSafeDefaultBranchScope(existing, defaultBranch) {
  const include = existing.conditions?.ref_name?.include
  const exclude = existing.conditions?.ref_name?.exclude
  // Whole-ruleset writes require one verified default selector and known
  // exclusions. Validate this scope independently of mutable ruleset names.
  return (
    (!existing.target || existing.target === 'branch') &&
    Array.isArray(include) &&
    include.length === 1 &&
    isDefaultBranchRef(include[0], defaultBranch) &&
    Array.isArray(exclude) &&
    exclude.every((ref) => isDefaultBranchRef(ref, defaultBranch))
  )
}

function assertSafeBranchScopes(loaded, checks, defaultBranch, adminsTeamId) {
  for (const existing of loaded) {
    assertPreservedProtections(existing, checks, defaultBranch)
    const managed = existing.name === REVIEW_RULESET_NAME || (checks && existing.name === PR_CI_RULESET_NAME)
    const wouldZero =
      (targetsDefaultBranch(existing, defaultBranch) || unresolvedDefaultBranchScope(existing, defaultBranch)) &&
      !hasAviatorBypass(existing) &&
      shouldZeroReviewCount(existing, adminsTeamId)
    if (!managed && !wouldZero) continue
    if (!hasSafeDefaultBranchScope(existing, defaultBranch)) {
      throw new Error(`refusing unsafe branch scope on ruleset ${existing.id} (${existing.name}); reconcile separately`)
    }
  }
}

export function reviewRulesetMatches(existing, { adminsTeamId, allowIntegration = false, defaultBranch } = {}) {
  if (existing.enforcement !== 'active') return false
  if (!targetsDefaultBranch(existing, defaultBranch)) return false
  if (!hasAdminsBypass(existing, adminsTeamId)) return false
  const bypass = existing.bypass_actors ?? []
  // An older `always` admins bypass is rewritten to `exempt` (CLUB-6297).
  const admins = bypass.filter((a) => isAdminsActor(a, adminsTeamId))
  if (admins.some((a) => a.bypass_mode !== ADMINS_BYPASS_MODE)) return false
  const extra = bypass.filter((a) => !isAdminsActor(a, adminsTeamId))
  if (allowIntegration) {
    if (extra.some((a) => a.actor_type !== 'Integration')) return false
  } else if (extra.length > 0) {
    return false
  }
  const params = pullRequestParams(existing)
  return Boolean(
    params &&
    params.required_approving_review_count === 1 &&
    params.require_code_owner_review === true &&
    params.dismiss_stale_reviews_on_push === true
  )
}

function assertEffectiveReview(loaded, reviewId, defaultBranch, checks, adminsTeamId) {
  const current = loaded.find((existing) => existing.id === reviewId)
  if (
    !current ||
    !hasSafeDefaultBranchScope(current, defaultBranch) ||
    !reviewRulesetMatches(current, { adminsTeamId, allowIntegration: true, defaultBranch })
  ) {
    throw new Error(`replacement review ruleset ${reviewId} is not effective; refusing further repair`)
  }
  // CI normalization replaces the full rule body. A concurrent rename must
  // never let that writer reuse the identity preserving approval protection.
  if (checks && current.name === PR_CI_RULESET_NAME) {
    throw new Error(`ruleset role collision on replacement ${reviewId}; refusing further repair`)
  }
}

export function isRepoRuleset(ruleset) {
  return !ruleset.source_type || ruleset.source_type === 'Repository'
}

export function hasIntegrationBypass(ruleset) {
  return (ruleset.bypass_actors ?? []).some((a) => a.actor_type === 'Integration')
}

export function hasAviatorBypass(ruleset) {
  return (ruleset.bypass_actors ?? []).some(
    (a) => a.actor_type === 'Integration' && Number(a.actor_id) === AVIATOR_APP_ID
  )
}

export function aviatorBypassActors(ruleset) {
  return (ruleset.bypass_actors ?? []).filter(
    (a) => a.actor_type === 'Integration' && Number(a.actor_id) === AVIATOR_APP_ID
  )
}

export function hasDeletionAndNonFastForward(ruleset) {
  const types = new Set((ruleset.rules ?? []).map((r) => r.type))
  return types.has('deletion') && types.has('non_fast_forward')
}

export function conditionsWithDefaultBranch(existing, defaultBranch) {
  const current = existing.conditions?.ref_name
  const include = Array.isArray(current?.include) ? [...current.include] : []
  const exclude = (current?.exclude ?? []).filter((ref) => !isDefaultBranchRef(ref, defaultBranch))
  if (!include.some((ref) => isDefaultBranchRef(ref, defaultBranch))) include.push('~DEFAULT_BRANCH')
  return { ref_name: { exclude, include } }
}

function prCiBypassOk(existing, { allowAviator = false } = {}) {
  const bypass = existing.bypass_actors ?? []
  if (bypass.length === 0) return true
  if (!allowAviator) return false
  return bypass.every((a) => a.actor_type === 'Integration' && Number(a.actor_id) === AVIATOR_APP_ID)
}

export function findConflictingBaseRuleset(loaded, exceptId, defaultBranch) {
  return loaded.find(
    (r) =>
      isRepoRuleset(r) &&
      r.id !== exceptId &&
      r.name !== PR_CI_RULESET_NAME &&
      targetsDefaultBranch(r, defaultBranch) &&
      (r.rules ?? []).some((rule) => rule.type === 'required_status_checks')
  )
}

export function prCiRulesetMatches(existing, checks, { allowAviator = false, defaultBranch } = {}) {
  if (existing.enforcement !== 'active') return false
  if (!targetsDefaultBranch(existing, defaultBranch)) return false
  if (!prCiBypassOk(existing, { allowAviator })) return false
  if (!hasDeletionAndNonFastForward(existing)) return false
  const params = pullRequestParams(existing)
  if (!params || params.required_approving_review_count !== 0) return false
  if (params.require_code_owner_review === true) return false
  const checkRule = (existing.rules ?? []).find((r) => r.type === 'required_status_checks')
  const checkParams = checkRule?.parameters
  if (checkParams?.do_not_enforce_on_create !== false) return false
  const liveChecks = (checkParams?.required_status_checks ?? []).map((c) => c.context)
  return (
    checks.length === liveChecks.length &&
    checks.every((c) => liveChecks.includes(c)) &&
    checkParams?.strict_required_status_checks_policy === true
  )
}

function ghJson(args, input) {
  const result = execFileSync('gh', args, {
    encoding: 'utf8',
    input,
    stdio: input === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
  })
  return result.trim() ? JSON.parse(result) : null
}

function getDefaultBranch(repo) {
  return ghJson(['api', `repos/${repo}`])?.default_branch
}

function getAdminsTeamId(owner) {
  return ghJson(['api', `orgs/${owner}/teams/${ADMINS_TEAM_SLUG}`])?.id
}

function listRulesetSummaries(repo) {
  const all = ghJson(['api', `repos/${repo}/rulesets?includes_parents=false`]) ?? []
  return all.filter(isRepoRuleset)
}

function getRuleset(repo, id) {
  return ghJson(['api', `repos/${repo}/rulesets/${id}`])
}

function createRuleset(repo, body) {
  return ghJson(['api', '--method', 'POST', `repos/${repo}/rulesets`, '--input', '-'], JSON.stringify(body))
}

function updateRuleset(repo, id, body) {
  return ghJson(['api', '--method', 'PUT', `repos/${repo}/rulesets/${id}`, '--input', '-'], JSON.stringify(body))
}

export function applyReviewRuleset({
  repo,
  checks,
  api = { getDefaultBranch, getAdminsTeamId, listRulesetSummaries, getRuleset, createRuleset, updateRuleset },
}) {
  const log = []
  const defaultBranch = api.getDefaultBranch?.(repo)
  if (typeof defaultBranch !== 'string' || defaultBranch.length === 0) {
    throw new Error('cannot verify repository default branch; refusing ruleset repair')
  }
  const adminsTeamId = requireAdminsTeamId(api.getAdminsTeamId?.(repo.split('/')[0]))
  const summaries = api.listRulesetSummaries(repo).filter(isRepoRuleset)
  const loaded = summaries.map((s) => api.getRuleset(repo, s.id)).filter(isRepoRuleset)

  assertSafeBranchScopes(loaded, checks, defaultBranch, adminsTeamId)

  // Validate a known base-rule conflict before creating or normalizing any
  // review requirements. A failed setup must not partially lower approvals.
  if (checks && !loaded.some((r) => r.name === PR_CI_RULESET_NAME)) {
    const conflict = findConflictingBaseRuleset(loaded, undefined, defaultBranch)
    if (conflict) {
      throw new Error(`refusing to create a second base ruleset; repair ${conflict.id} (${conflict.name})`)
    }
  }

  let review = loaded.find((r) => r.name === REVIEW_RULESET_NAME)
  if (!review) {
    review = api.createRuleset(repo, reviewRulesetBody(adminsTeamId))
    log.push(`created review ruleset ${review.id}`)
  } else if (hasIntegrationBypass(review)) {
    if (!reviewRulesetMatches(review, { adminsTeamId, allowIntegration: true, defaultBranch })) {
      const body = reviewRulesetBody(adminsTeamId)
      body.bypass_actors = [
        ...body.bypass_actors,
        ...(review.bypass_actors ?? []).filter((a) => a.actor_type === 'Integration'),
      ]
      api.updateRuleset(repo, review.id, putBodyFromExisting(review, body))
      log.push(`updated review ruleset ${review.id} (preserved Integration bypass)`)
    } else {
      log.push(`review ruleset ${review.id} already matches (Integration bypass preserved)`)
    }
  } else if (!reviewRulesetMatches(review, { adminsTeamId, defaultBranch })) {
    api.updateRuleset(repo, review.id, putBodyFromExisting(review, reviewRulesetBody(adminsTeamId)))
    log.push(`updated review ruleset ${review.id}`)
  } else {
    log.push(`review ruleset ${review.id} already matches`)
  }

  const afterReview = api
    .listRulesetSummaries(repo)
    .filter(isRepoRuleset)
    .map((s) => api.getRuleset(repo, s.id))
    .filter(isRepoRuleset)
  assertSafeBranchScopes(afterReview, checks, defaultBranch, adminsTeamId)
  assertEffectiveReview(afterReview, review.id, defaultBranch, checks, adminsTeamId)
  const toZero = afterReview.filter(
    (existing) =>
      isRepoRuleset(existing) &&
      existing.id !== review.id &&
      targetsDefaultBranch(existing, defaultBranch) &&
      !hasAviatorBypass(existing) &&
      shouldZeroReviewCount(existing, adminsTeamId)
  )
  for (const existing of toZero) {
    const body = putBodyFromExisting(existing, { rules: zeroedPullRequestRules(existing) })
    api.updateRuleset(repo, existing.id, body)
    log.push(`zeroed review count on ruleset ${existing.id} (${existing.name})`)
  }

  if (checks) {
    const refreshed = api
      .listRulesetSummaries(repo)
      .filter(isRepoRuleset)
      .map((s) => api.getRuleset(repo, s.id))
      .filter(isRepoRuleset)
    assertSafeBranchScopes(refreshed, checks, defaultBranch, adminsTeamId)
    assertEffectiveReview(refreshed, review.id, defaultBranch, checks, adminsTeamId)
    let prCi = refreshed.find((r) => r.name === PR_CI_RULESET_NAME)
    const body = prCiRulesetBody(checks, prCi)
    if (!prCi) {
      const conflict = findConflictingBaseRuleset(refreshed, undefined, defaultBranch)
      if (conflict) {
        throw new Error(`refusing to create a second base ruleset; repair ${conflict.id} (${conflict.name})`)
      }
      prCi = api.createRuleset(repo, body)
      log.push(`created PR+CI ruleset ${prCi.id}`)
    } else if (hasAviatorBypass(prCi)) {
      if (prCiRulesetMatches(prCi, checks, { allowAviator: true, defaultBranch })) {
        log.push(`PR+CI ruleset ${prCi.id} already matches (Aviator bypass preserved)`)
      } else {
        body.conditions = conditionsWithDefaultBranch(prCi, defaultBranch)
        body.bypass_actors = aviatorBypassActors(prCi)
        api.updateRuleset(repo, prCi.id, putBodyFromExisting(prCi, body))
        log.push(`updated PR+CI ruleset ${prCi.id} (preserved Aviator bypass)`)
      }
    } else if (!prCiRulesetMatches(prCi, checks, { defaultBranch })) {
      body.conditions = conditionsWithDefaultBranch(prCi, defaultBranch)
      api.updateRuleset(repo, prCi.id, putBodyFromExisting(prCi, body))
      log.push(`updated PR+CI ruleset ${prCi.id}`)
    } else {
      log.push(`PR+CI ruleset ${prCi.id} already matches`)
    }
  }

  return { log, reviewId: review.id }
}

function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`apply-review-ruleset: ${err.message}`)
    console.error('usage: node scripts/ci/apply-review-ruleset.mjs --repo owner/name [--checks "check-a,check-b"]')
    process.exit(1)
  }
  if (args.help) {
    console.log('usage: node scripts/ci/apply-review-ruleset.mjs --repo owner/name [--checks "check-a,check-b"]')
    return
  }
  try {
    const { log, reviewId } = applyReviewRuleset({ repo: args.repo, checks: args.checks })
    for (const line of log) console.log(`apply-review-ruleset: ${line}`)
    console.log(`apply-review-ruleset: OK — ${args.repo} review ruleset ${reviewId}`)
  } catch (err) {
    console.error(`apply-review-ruleset: ${err.message}`)
    process.exit(1)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
