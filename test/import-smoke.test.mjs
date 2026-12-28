#!/usr/bin/env node
/**
 * Import-time smoke test: every local row the preset or bundle mounts must load
 * cleanly without optional peer packages (such as the removed dsh-ops peer).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT_URL = new URL('../', import.meta.url)

const LOCAL_MODULES = [
  './index.mjs',
  './preset/behavior.mjs',
  './preset/tier-cap.mjs',
  './preset/plan-bridge.mjs',
  './preset/turn-guard.mjs',
  './preset/commands.mjs',
  './preset/client-support.mjs',
  './preset/task-board.mjs',
  './preset/uninstall-guard.mjs',
]

let failed = 0
for (const relative of LOCAL_MODULES) {
  const url = new URL(relative, ROOT_URL).href
  try {
    const namespace = await import(url)
    const isEntry = relative.endsWith('/index.mjs')
    if (!isEntry && typeof namespace.apply !== 'function') {
      console.error(`  - ${relative}: exports no apply() function`)
      failed += 1
      continue
    }
    console.log(`  ok  ${relative} loads${isEntry ? ' (package entry)' : '; apply() exported'}`)
  } catch (error) {
    console.error(`  - ${relative}: import failed: ${String((error && error.message) || error)}`)
    failed += 1
  }
}

// Negative guard: retired modules must stay absent from the package root files.
for (const retired of ['preset/compaction.mjs', 'preset/ops-integration.mjs']) {
  try {
    readFileSync(fileURLToPath(new URL(`./${retired}`, ROOT_URL)), 'utf8')
    console.error(`  - retired module still exists: ${retired}`)
    failed += 1
  } catch (error) {
    if (error?.code === 'ENOENT') console.log(`  ok  retired module absent: ${retired}`)
    else {
      console.error(`  - could not check ${retired}: ${error.message}`)
      failed += 1
    }
  }
}

if (failed > 0) {
  console.error(`\n${failed} import smoke checks failed`)
  process.exit(1)
}
console.log(`\nAll ${LOCAL_MODULES.length} local modules import cleanly`)
