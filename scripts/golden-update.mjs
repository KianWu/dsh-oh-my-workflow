#!/usr/bin/env node
/**
 * Rewrite the golden decision baseline — the **only** writer of
 * `test/fixtures/golden-decisions.json`.
 *
 *   node scripts/golden-update.mjs            # rewrite and print the diff summary
 *   node scripts/golden-update.mjs --check    # exit 1 when the baseline is stale
 *
 * `npm test` never calls this script: a decision change must fail the suite and
 * be reviewed, not be absorbed automatically. When a change is intended, run
 * this, read the printed rule totals, and explain the change in the commit
 * message / CHANGELOG.
 *
 * @module dsh-oh-my-workflow/scripts/golden-update
 */
import { readFileSync, writeFileSync } from 'node:fs'

import { GOLDEN_FILE, guardOptions, replayAll } from './golden-lib.mjs'

const NOTE = [
  'Guard decision baseline for the trimmed real session logs in',
  'test/fixtures/sessions/. Written only by scripts/golden-update.mjs;',
  'test/golden.test.mjs fails when a replay disagrees with it.',
  'observed is off: a log replay has no live workspaceChanges service.',
].join(' ')

function describeOptions(options) {
  return {
    failStreak: options.failStreak,
    anyFailStreak: options.anyFailStreak,
    evidenceScope: options.evidenceScope,
    assumeOfficialShellSuccess: options.assumeOfficialShellSuccess,
    documentationSuffixes: [...options.documentationSuffixes],
    observed: 'off (observedMutations: [])',
  }
}

const { logs, totals } = replayAll()
const next = {
  schema: 1,
  note: NOTE,
  guardOptions: describeOptions(guardOptions()),
  totals,
  logs,
}

const previousText = (() => {
  try {
    return readFileSync(GOLDEN_FILE, 'utf8')
  } catch {
    return null
  }
})()
const nextText = `${JSON.stringify(next, null, 2)}\n`

if (process.argv.includes('--check')) {
  if (previousText === nextText) {
    console.log('✅ 金标准基线是最新的')
    process.exit(0)
  }
  console.error('❌ 金标准基线与当前回放不一致；确认改动符合预期后运行：node scripts/golden-update.mjs')
  process.exit(1)
}

writeFileSync(GOLDEN_FILE, nextText, 'utf8')

console.log(`已写入 ${GOLDEN_FILE}`)
console.log(`  日志 ${totals.logs} 份，轮次 ${totals.turns} 个`)
console.log(`  规则：${JSON.stringify(totals.rules)}`)
console.log(`  缺证据轮次 ${totals.evidenceMissing}；纯文档豁免 ${totals.documentationOnly}；有改动轮次 ${totals.turnsWithMutations}（改动 ${totals.mutations} 次）`)
console.log(`  有验证轮次 ${totals.turnsWithVerifications}（验证 ${totals.verifications} 次）；有尾部失败轮次 ${totals.turnsWithFailures}`)
if (previousText === null) {
  console.log('  （此前没有基线，这是首次生成）')
} else if (previousText === nextText) {
  console.log('  （内容与之前完全一致，diff 为空）')
} else {
  console.log('  ⚠ 内容有变化：请 review git diff，并在提交信息或 CHANGELOG 里说明决策为什么变')
}
