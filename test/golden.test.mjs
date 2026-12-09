/**
 * Golden session-log regression.
 *
 * Replays every trimmed real log in `test/fixtures/sessions/` through the pure
 * guard path (`preset/guard/events.mjs` + `evaluateTurn`) and compares each
 * turn's decision with `test/fixtures/golden-decisions.json`. No model, no
 * host, no network — a few hundred milliseconds.
 *
 * It also pins the fixtures themselves, because a regression suite is only as
 * trustworthy as its inputs:
 *  - every `*.jsonl` is listed in `MANIFEST.json`, and nothing else is;
 *  - every fixture stays under the 300 KB budget;
 *  - no fixture contains a credential-shaped or user-name-shaped string;
 *  - the recorded soft-keyword counts still match.
 *
 * The baseline is never rewritten here. When a decision changes on purpose,
 * run `node scripts/golden-update.mjs` and review the diff.
 */
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'

import {
  GOLDEN_FILE,
  MANIFEST_FILE,
  MAX_FIXTURE_BYTES,
  ROOT,
  SESSIONS_DIR,
  containsPathPrefix,
  defaultRedactLiterals,
  listFixtures,
  readJson,
  readLog,
  replayAll,
  scanFixture,
  sizeOf,
} from '../scripts/golden-lib.mjs'

let passed = 0
const check = (label, fn) => {
  fn()
  console.log(`  ok  ${label}`)
  passed += 1
}

const baseline = readJson(GOLDEN_FILE)
const manifest = readJson(MANIFEST_FILE)
const fixtures = listFixtures()
const fileNames = fixtures.map(file => file.split(/[\\/]/).pop())

check('基线与清单存在且结构正确', () => {
  assert.ok(baseline !== null, `读不到 ${GOLDEN_FILE}；先运行 node scripts/golden-update.mjs`)
  assert.equal(baseline.schema, 1)
  assert.ok(baseline.logs !== null && typeof baseline.logs === 'object')
  assert.ok(baseline.totals !== null && typeof baseline.totals === 'object')
  assert.ok(manifest !== null, `读不到 ${MANIFEST_FILE}`)
  assert.equal(manifest.schema, 1)
  assert.ok(Array.isArray(manifest.fixtures))
})

check('清单与磁盘上的 fixture 一一对应', () => {
  const listed = manifest.fixtures.map(entry => entry.file).sort()
  assert.deepEqual(listed, [...fileNames].sort(), 'MANIFEST.json 与 test/fixtures/sessions 里的 *.jsonl 不一致')
})

check('每个 fixture 都在体积预算内（< 300 KB）', () => {
  for (const file of fixtures) {
    const bytes = sizeOf(file)
    assert.ok(bytes !== null, `${file} 不存在`)
    assert.ok(bytes <= MAX_FIXTURE_BYTES, `${file} 有 ${bytes} 字节，超过 ${MAX_FIXTURE_BYTES}`)
  }
})

check('每个 fixture 都能解析成事件，且没有坏行', () => {
  for (const file of fixtures) {
    const { events, badLines } = readLog(file)
    assert.ok(events.length > 0, `${file} 没有任何事件`)
    assert.equal(badLines, 0, `${file} 有 ${badLines} 行无法解析`)
  }
})

check('fixture 里没有凭证形状、用户名、用户主目录或任何绝对路径', () => {
  // Unconditional: whatever this machine is called, it must not appear in a
  // committed fixture. The stoplist keeps a machine whose account name is a
  // common word from failing the suite on ordinary prose.
  const GENERIC = new Set(['user', 'users', 'admin', 'root', 'home', 'test', 'code', 'work', 'node', 'temp', 'data'])
  const machineLiterals = defaultRedactLiterals().filter(literal => !GENERIC.has(literal.toLowerCase()))
  const workspaceRoots = [ROOT, dirname(ROOT)]
  for (const file of fixtures) {
    const name = file.split(/[\\/]/).pop()
    const { text } = readLog(file)
    const scan = scanFixture(text, { literals: machineLiterals })
    assert.deepEqual(scan.hard, {}, `${name} 里有凭证形状的字符串：${JSON.stringify(scan.hard)}`)
    assert.deepEqual(scan.literals, {}, `${name} 里出现了本机用户名或主目录名：${JSON.stringify(scan.literals)}`)
    assert.equal(scan.userHomes, 0, `${name} 里仍有 X:\\Users\\<名字> 形式的路径`)
    assert.equal(scan.driveRoots, 0, `${name} 里仍有盘符绝对路径（应只剩占位符）`)
    for (const root of workspaceRoots) {
      assert.equal(
        containsPathPrefix(text, root),
        false,
        `${name} 里出现了本机工作区前缀 ${root}`,
      )
    }
  }
})

check('软关键字与环境变量名计数与清单一致（新增一次出现会被发现）', () => {
  for (const entry of manifest.fixtures) {
    const file = `${SESSIONS_DIR}/${entry.file}`.replace(/\//g, '\\')
    const { text } = readLog(file)
    const scan = scanFixture(text)
    assert.deepEqual(
      scan.soft,
      entry.sensitive?.soft ?? {},
      `${entry.file} 的软关键字计数与 MANIFEST.json 不一致（实际 ${JSON.stringify(scan.soft)}）`,
    )
    assert.deepEqual(entry.sensitive?.hard ?? {}, {}, `${entry.file} 的清单里记录了硬命中`)
    assert.equal(entry.sensitive?.userHomes ?? 0, 0, `${entry.file} 的清单里记录了用户主目录`)
    assert.equal(entry.sensitive?.driveRoots ?? 0, 0, `${entry.file} 的清单里记录了绝对路径`)
  }
})

check('清单里登记了脱敏前缀与软命中复核说明', () => {
  for (const entry of manifest.fixtures) {
    assert.ok(
      Array.isArray(entry.redactPrefixDigests) && entry.redactPrefixDigests.length > 0,
      `${entry.file} 没有登记 redactPrefixDigests`,
    )
    assert.ok(
      typeof entry.softNote === 'string' && entry.softNote !== '',
      `${entry.file} 没有 softNote（软命中需要写明已复核）`,
    )
    const digests = Array.isArray(entry.redactLiteralDigests) ? entry.redactLiteralDigests : []
    assert.ok(digests.length > 0, `${entry.file} 没有登记 redactLiteralDigests`)
  }
})

// ---- the regression itself ----
const { logs, totals } = replayAll(fixtures)

check('回放覆盖基线里的每一份日志，且没有多余的日志', () => {
  assert.deepEqual(Object.keys(logs).sort(), Object.keys(baseline.logs).sort())
})

const mismatches = []
for (const [name, decisions] of Object.entries(logs)) {
  const expected = baseline.logs[name]
  if (!Array.isArray(expected)) {
    mismatches.push(`${name}：基线里没有这份日志的记录`)
    continue
  }
  const expectedTurns = expected.map(decision => decision.turn)
  const actualTurns = decisions.map(decision => decision.turn)
  if (JSON.stringify(expectedTurns) !== JSON.stringify(actualTurns)) {
    mismatches.push(`${name}：轮次集合变了，期望 ${JSON.stringify(expectedTurns)}，实际 ${JSON.stringify(actualTurns)}`)
    continue
  }
  for (let index = 0; index < decisions.length; index += 1) {
    const actual = decisions[index]
    const want = expected[index]
    const fields = Object.keys(want).filter(key => key !== 'turn')
    for (const field of fields) {
      if (JSON.stringify(want[field]) !== JSON.stringify(actual[field])) {
        mismatches.push([
          `${name} turn ${actual.turn} 字段 ${field}：`,
          `  期望 ${JSON.stringify(want[field])}`,
          `  实际 ${JSON.stringify(actual[field])}`,
        ].join('\n'))
      }
    }
  }
}

check('逐轮决策与基线一致', () => {
  assert.equal(
    mismatches.length,
    0,
    `${mismatches.length} 处决策与基线不一致：\n${mismatches.join('\n')}\n\n` +
    '如果这是有意的规则改动：node scripts/golden-update.mjs，然后 review git diff 并说明原因。',
  )
})

check('基线的规则汇总与逐轮明细一致', () => {
  assert.deepEqual(totals, baseline.totals, '汇总计数与明细不一致；重新运行 node scripts/golden-update.mjs')
})

console.log(`\n✅ 金标准回归通过：${totals.logs} 份日志 / ${totals.turns} 个轮次 / 规则 ${JSON.stringify(totals.rules)}（${passed} 项）`)
