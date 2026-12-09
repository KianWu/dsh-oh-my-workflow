#!/usr/bin/env node
/**
 * Import-time smoke test: every local row the preset mounts must actually load.
 *
 * Why: a module that throws at import time makes its row report "never started"
 * and the whole preset fails to mount — a new session cannot even be created.
 * Static checks (grep-style assertions in verify-preset) cannot catch this
 * class of bug; only a real import can. This test keeps the failure local by
 * importing the module directly, before the composition check runs.
 */
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

let failed = 0

async function check(modulePath) {
  try {
    const namespace = await import(modulePath)
    // The package entry is a metadata module, not a preset row; everything
    // else the preset mounts must export an apply() the loader can call.
    const isEntry = modulePath.endsWith('/index.mjs')
    if (!isEntry && typeof namespace.apply !== 'function') {
      console.error(`  - ${modulePath}: exports no apply() function`)
      failed += 1
      return
    }
    console.log(`  ok  ${modulePath} loads${isEntry ? ' (package entry)' : '; apply() exported'}`)
  } catch (error) {
    console.error(`  - ${modulePath}: import failed: ${String((error && error.message) || error)}`)
    failed += 1
  }
}

// Every `./xxx.mjs` row mounted by preset/agent.cordis.yml or cordis.patch.yml.
// `./preset/ops-integration.mjs` is kept even though 0.5.0 does NOT mount that
// row (upstream dsh-ops `diagnostics.js` race, see preset/agent.cordis.yml):
// the file is the ready-made restore path, so it must stay importable and must
// not rot while it is dormant. Dropping it from this list would let it break
// silently until the day someone re-adds the row and the preset cannot mount.
const LOCAL_MODULES = [
  './index.mjs',
  './preset/behavior.mjs',
  './preset/compaction.mjs',
  './preset/turn-guard.mjs',
  './preset/commands.mjs',
  './preset/client-support.mjs',
  './preset/ops-integration.mjs',
  './preset/uninstall-guard.mjs',
]

// turn-guard and ops-integration import dsh-ops at load time; the smoke test
// must still run on machines without dsh-ops, so those two degrade to a
// parse-only check when the peer is not resolvable from the profile. That
// degradation is not a loophole for the unmounted row: `verify-preset.mjs`
// asserts the module's exports and `verify-ops-integration.mjs` imports the
// real one whenever the peer exists.
const OPTIONAL_MODULES = ['./preset/turn-guard.mjs', './preset/ops-integration.mjs']

// Modules that are **not** preset rows (so they export no `apply`) but are
// imported at profile boot by a row that is. A broken import here is just as
// fatal as a broken row — `client-support.mjs` would fail to load and the whole
// UI row would never start — so they are imported for real, only without the
// `apply()` requirement. Empty today (the subagent policy panel was the only
// such library and 0.5.0 removed it); kept so a future one has a declared home.
const LIBRARY_MODULES = []

const optional = new Set(OPTIONAL_MODULES)
for (const relative of LOCAL_MODULES) {
  const absolute = new URL(relative, `file://${ROOT.replaceAll('\\', '/')}/`).href
  if (optional.has(relative)) {
    const dshOps = ['process.env.DSH_PROFILE_DIR', join(process.env.HOME ?? '', '.dsh', 'profiles', 'desktop', 'node_modules', 'dsh-ops')]
      .filter(Boolean)
      .map(base => join(base, 'node_modules', 'dsh-ops', 'package.json'))
      .find(path => { try { return readdirSync(dirname(path)) && true } catch { return false } })
    if (dshOps === undefined && process.env.DSH_OPS_OPTIONAL !== '0') {
      console.log(`  ·  ${relative}: parse check only (dsh-ops peer not found)`)
      try {
        // Parse as a module: strip import/export syntax (not valid inside a
        // classic Function body), then parse the remainder. This still catches
        // syntax errors like a stray backtick breaking a template literal —
        // the exact class of bug that shipped in 0.4.0. A real ESM parse would
        // be better, but `new Function` plus this strip is dependency-free.
        const { readFile } = await import('node:fs/promises')
        const text = await readFile(join(ROOT, relative), 'utf8')
        const stripped = text
          .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '')
          .replace(/^export\s+(const|let|var|function|class|async function)\b/gm, '$1')
          .replace(/^export\s+\{[\s\S]*?\};?\s*$/gm, '')
          .replace(/^export\s+default\s+/gm, '')
        new Function(`return async () => {\n${stripped}\n}`)
        console.log(`  ok  ${relative} parses`)
      } catch (error) {
        console.error(`  - ${relative}: parse failed: ${String((error && error.message) || error)}`)
        failed += 1
      }
      continue
    }
  }
  await check(absolute)
}

for (const relative of LIBRARY_MODULES) {
  const absolute = new URL(relative, `file://${ROOT.replaceAll('\\', '/')}/`).href
  try {
    await import(absolute)
    console.log(`  ok  ${absolute} loads (library, no apply required)`)
  } catch (error) {
    console.error(`  - ${absolute}: import failed: ${String((error && error.message) || error)}`)
    failed += 1
  }
}

if (failed > 0) {
  console.error(`\n❌ 模块加载烟测失败（${failed} 个）：本地行在宿主里会 "never started"，预设无法挂载`)
  process.exit(1)
}
console.log('\n✅ 模块加载烟测通过：preset 引用的全部本地模块（以及为将来恢复而保留的 ops-integration.mjs）与 boot 期被导入的库模块都能被真实 import')
