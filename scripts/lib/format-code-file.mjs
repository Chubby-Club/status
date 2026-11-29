/**
 * CLUB-5405 — format one JS/TS code file the way `npm run format` does: the repo's Prettier config,
 * the same code-file glob, and the files the ignore files exclude left alone.
 * Shared by the pre-commit hook and the after-edit hook. The governance pack publishes it with
 * format-policy.json, the one source of the pinned Prettier version, the code-file glob and the
 * ignore files (CLUB-5411).
 *
 * The hooks format only with the Prettier package.json pins at the format adoption
 * (format-status.mjs), never a copy another dependency happens to install (CLUB-7580).
 */
import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatEnforced, pinnedPrettier } from './format-status.mjs'

export const FORMAT_POLICY = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'format-policy.json'), 'utf8')
)

const extensions = /^\*\*\/\*\.\{([a-z]+(?:,[a-z]+)*)\}$/.exec(FORMAT_POLICY.codeGlob)?.[1]
if (!extensions) throw new Error('format-policy.json: codeGlob must be **/*.{ext,...}')
export const CODE_RE = new RegExp(`\\.(${extensions.replaceAll(',', '|')})$`)

/** Prettier from the repo's node_modules, or null when it is not installed. */
export async function loadPrettier() {
  try {
    return await import('prettier')
  } catch {
    return null
  }
}

/**
 * The Prettier to format with in the repository at `root`, or why there is none:
 *   { prettier }                  — the repository adopted the format policy and the pinned version is installed;
 *   { notAdopted: true }          — package.json does not record the adoption: format nothing;
 *   { pinned, found }             — the pin is `pinned` but `found` (a version, or null) is installed.
 */
export async function loadPinnedPrettier(root) {
  let packageJson
  try {
    packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  } catch {
    // No readable package.json records no adoption.
    packageJson = {}
  }
  if (!formatEnforced(packageJson)) return { notAdopted: true }
  const pinned = pinnedPrettier(packageJson)
  const prettier = await loadPrettier()
  if (prettier?.version === pinned) return { prettier }
  return { pinned, found: prettier?.version ?? null }
}

/** One line on why a hook does not format, for a result of loadPinnedPrettier without `prettier`. */
export function notFormattingReason({ notAdopted, pinned, found }) {
  if (notAdopted) {
    return (
      'Not formatting: this repository has not adopted the format policy (scripts/format-adopt.mjs). ' +
      '`npm run format` formats with the policy Prettier.'
    )
  }
  const installed = found ? `Prettier ${found} is installed` : 'Prettier is not installed'
  return `Not formatting: package.json pins Prettier ${pinned} but ${installed}; run \`npm ci\`. CI checks the format.`
}

/** The formatted text, or null when the file is not a code file or is ignored. */
export async function formatCode(prettier, root, path, text) {
  const file = isAbsolute(path) ? path : join(root, path)
  if (!CODE_RE.test(file)) return null
  // A listed ignore file that does not exist ignores nothing.
  const ignorePath = FORMAT_POLICY.ignoreFiles.map((name) => join(root, name))
  if ((await prettier.getFileInfo(file, { ignorePath })).ignored) return null
  const options = await prettier.resolveConfig(file, { editorconfig: true })
  return prettier.format(text, { ...options, filepath: file })
}
