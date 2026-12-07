#!/usr/bin/env node
/**
 * audit-pr-description.mjs — portable PR description gate (governance pack).
 *
 * Satellite-safe variant: no hub partner `/api/v1/*` blast-radius section.
 * The hub ships the full version with `## Partner API impact` in the hub.
 *
 * Required sections (headers must match character-for-character):
 *   1. ## Summary
 *   2. ## Edge cases enumerated   (≥3 bullets, OR "N/A — <reason>")
 *   3. ## Live verification
 *   4. ## Rollback notes
 *
 * Bypass: `[skip-edge-cases]` in the PR description (not allowed on hub partner PRs).
 *
 * Dependency-bot PRs are exempt (CLUB-9666): their bodies never carry the sections.
 */

import { readFileSync } from 'node:fs'

// Exempt by who opened the PR, never by branch name alone (CLUB-9666): a person's
// branch named dependabot-x or bot/governance-bump-foo stays gated. The author comes
// from PR_AUTHOR when the workflow passes it, else from the pull_request event payload
// Actions writes to GITHUB_EVENT_PATH, so a satellite's existing workflow needs no
// change. With neither, the bot's own branch prefix counts only while the bot itself
// triggered the run (same fallback as the hub-service gate, CLUB-5114). Governance-bump
// and post-merge-audit PRs carry all four sections, so they need no exemption.
const BOT_AUTHORS = new Set(['dependabot[bot]', 'renovate[bot]'])
const BOT_HEAD_REF_RE = /^(dependabot|renovate)\//

function eventPrAuthor() {
  const path = process.env.GITHUB_EVENT_PATH
  if (!path) return ''
  try {
    const login = JSON.parse(readFileSync(path, 'utf8'))?.pull_request?.user?.login
    return typeof login === 'string' ? login : ''
  } catch {
    return ''
  }
}

const prAuthor = process.env.PR_AUTHOR || eventPrAuthor()
const headRef = process.env.GITHUB_HEAD_REF ?? ''
const actor = process.env.GITHUB_ACTOR ?? ''
if (prAuthor && BOT_AUTHORS.has(prAuthor)) {
  console.log(`audit-pr-description: dependency-bot PR (${prAuthor}) — exempt from description gate.`)
  process.exit(0)
}
if (!prAuthor && BOT_HEAD_REF_RE.test(headRef) && BOT_AUTHORS.has(actor)) {
  console.warn(
    `audit-pr-description: WARNING — no PR_AUTHOR from the workflow or the event payload; exempting ${headRef} on its head branch and actor ${actor} (CLUB-9666).`
  )
  console.log(`audit-pr-description: dependency-bot PR (${actor}) — exempt from description gate.`)
  process.exit(0)
}

// Warn only: renaming an open PR's head branch closes the PR on GitHub (CLUB-4287).
if ((process.env.GITHUB_HEAD_REF ?? '').startsWith('claude/')) {
  console.warn(
    `audit-pr-description: WARNING — head branch ${process.env.GITHUB_HEAD_REF} uses the claude/ prefix; new branches must use <name>/club-NN-slug (CLUB-4287).`
  )
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function loadBody() {
  const inline = arg('body')
  if (inline) return inline

  const file = arg('body-file')
  if (file) {
    try {
      return readFileSync(file, 'utf8')
    } catch (err) {
      console.error(`audit-pr-description: failed to read --body-file ${file}: ${err.message}`)
      process.exit(1)
    }
  }

  if (process.env.PR_BODY) {
    return process.env.PR_BODY.replace(/\r\n/g, '\n')
  }

  return null
}

const body = loadBody()
if (body == null) {
  console.log('audit-pr-description: no PR body available (local run or non-PR event). Skipping.')
  process.exit(0)
}

const bodySansComments = body.replace(/<!--[\s\S]*?-->/g, '')

function stripInlineCode(text) {
  return text.replace(/`[^`]*`/g, '')
}

function hasSkipEdgeCasesBypass(text) {
  return /\[skip-edge-cases\]/i.test(stripInlineCode(text))
}

const failures = /** @type {string[]} */ ([])

if (hasSkipEdgeCasesBypass(bodySansComments)) {
  console.log('audit-pr-description: [skip-edge-cases] bypass detected — logged in weekly RCA.')
}

const REQUIRED_HEADINGS = [
  { re: /^##\s+Summary\s*$/im, label: 'Summary' },
  { re: /^##\s+Edge cases enumerated\s*$/im, label: 'Edge cases enumerated' },
  { re: /^##\s+Live verification\s*$/im, label: 'Live verification' },
  { re: /^##\s+Rollback notes\s*$/im, label: 'Rollback notes' },
]

function extractSection(text, headingRe) {
  const lines = text.split('\n')
  let startIdx = -1
  for (let i = 0; i < lines.length; i++) {
    if (headingRe.test(lines[i])) {
      startIdx = i + 1
      break
    }
  }
  if (startIdx === -1) return null

  let endIdx = lines.length
  for (let j = startIdx; j < lines.length; j++) {
    if (/^##\s+/.test(lines[j])) {
      endIdx = j
      break
    }
  }
  return lines.slice(startIdx, endIdx).join('\n').trim()
}

function stripHtmlComments(s) {
  return s.replace(/<!--[\s\S]*?-->/g, '')
}

function countBullets(section) {
  const cleaned = stripHtmlComments(section)
  return cleaned
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => /^[-*]\s+\S/.test(l)).length
}

function hasNotApplicable(section) {
  const cleaned = stripHtmlComments(section).trim()
  return /^N\/?A\s*[—–\-:]\s*\S+/im.test(cleaned)
}

function hasContent(section) {
  const cleaned = stripHtmlComments(section).trim()
  if (!cleaned) return false
  const concrete = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^[-*]\s*$/.test(l))
  return concrete.length > 0
}

for (const heading of REQUIRED_HEADINGS) {
  const section = extractSection(body, heading.re)
  if (section == null) {
    failures.push(`Missing required section: ## ${heading.label}`)
    continue
  }
  if (!hasContent(section) && !hasNotApplicable(section)) {
    failures.push(`Empty section: ## ${heading.label} — fill in or write "N/A — <reason>".`)
  }
}

const edgeSection = extractSection(body, REQUIRED_HEADINGS[1].re)
if (edgeSection != null && hasContent(edgeSection) && !hasNotApplicable(edgeSection)) {
  const bulletCount = countBullets(edgeSection)
  const bypass = hasSkipEdgeCasesBypass(bodySansComments)
  if (bulletCount < 3 && !bypass) {
    failures.push(
      `Edge cases enumerated: only ${bulletCount} bullet(s) found, ≥3 required (or "N/A — <reason>", or [skip-edge-cases] bypass).`
    )
  }
}

// Claude attribution (CLUB-4287): Aviator writes the squash commit from the PR
// body, so an attribution footer or trailer there lands on main. Text quoted in
// a code span or a fenced block is documentation of the rule and does not count.
const CLAUDE_FOOTER_RE = /generated\s+with\s+\[?\s*claude\s+code\b/i
const CLAUDE_TRAILER_RE = /^\s*co-authored-by:\s*claude\b/i
const FENCED_BLOCK_RE = /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm

function claudeAttributionLines(text) {
  return text
    .replace(FENCED_BLOCK_RE, '')
    .split('\n')
    .map((line) => stripInlineCode(line).trim())
    .filter((line) => CLAUDE_FOOTER_RE.test(line) || CLAUDE_TRAILER_RE.test(line))
    .map((line) => (line.length > 80 ? `${line.slice(0, 77)}...` : line))
}

const attributionLines = claudeAttributionLines(bodySansComments)
if (attributionLines.length > 0) {
  failures.push(
    `Claude attribution in the PR body: ${attributionLines.map((line) => `"${line}"`).join(', ')}. ` +
      'No Claude attribution: Aviator squashes from the PR body, so it would land on main. ' +
      'Edit the PR description to remove it; the check re-runs on edit.'
  )
}

if (failures.length === 0) {
  console.log('audit-pr-description: ✅ all required sections present.')
  process.exit(0)
}

console.error('')
console.error(`❌ audit-pr-description FAILED with ${failures.length} issue(s):`)
console.error('')
for (const f of failures) console.error(`  • ${f}`)
console.error('')
console.error('See .github/PULL_REQUEST_TEMPLATE.md and docs/QUALITY_PLAYBOOK.md §Phase 3.')
console.error('')
process.exit(1)
