#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { runCommitMessageHook } from '../lib/commit-msg-hook.mjs'
process.exitCode = runCommitMessageHook({ repoRoot: fileURLToPath(new URL('../../', import.meta.url)) })
