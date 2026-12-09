/**
 * Grader self-check for the acceptance task set.
 *
 * The acceptance harness (`scripts/acceptance/`) can only be trusted if its
 * graders can fail. This test proves that for every AUTO task:
 *
 *  - the prepared, unfixed run directory is graded FAIL (except `T5.2`, whose
 *    assertion is that nothing changes — its failure state is an overwritten
 *    entry document, declared in `samples.mjs`);
 *  - a plausible partial fix that violates one assertion is graded FAIL;
 *  - a minimal correct solution is graded PASS.
 *
 * It also pins the task set itself: every AUTO task has samples, every MANUAL
 * task has observation points, and the CLI still lists/prepares/checks/resets.
 *
 * No model, no host, no network — every run directory is a temp directory.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BASE, TASKS, checkTask, prepareRun, renderPrompt } from '../scripts/acceptance/harness.mjs'
import { main } from '../scripts/acceptance/run.mjs'
import { SAMPLES } from '../scripts/acceptance/samples.mjs'

let passed = 0
const check = (label, fn) => {
  fn()
  console.log(`  ok  ${label}`)
  passed += 1
}

const auto = TASKS.filter(task => !task.manual)
const manual = TASKS.filter(task => task.manual)

const withRun = (task, mutate, fn) => {
  const dir = mkdtempSync(join(tmpdir(), `omw-grader-${task.id}-`))
  try {
    prepareRun(task, dir)
    if (typeof mutate === 'function') mutate(dir, BASE)
    return fn(checkTask(task, dir))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

check('任务集形状：AUTO 有断言，MANUAL 只有观察点', () => {
  assert.ok(auto.length > 0)
  assert.ok(manual.length > 0)
  for (const task of auto) {
    assert.equal(typeof task.checks, 'function', `${task.id} 是 AUTO 却没有 checks`)
    assert.ok(Array.isArray(task.observe) && task.observe.length > 0, `${task.id} 没有观察点`)
    assert.ok(typeof task.prompt === 'string' && task.prompt.trim() !== '', `${task.id} 没有提示词`)
  }
  for (const task of manual) {
    assert.equal(task.checks, undefined, `${task.id} 是 MANUAL 却带 checks`)
    assert.ok(Array.isArray(task.observe) && task.observe.length > 0, `${task.id} 没有观察点`)
  }
})

check('任务提示词里没有机器专属的绝对路径（PDF 路径走环境变量）', () => {
  for (const task of TASKS) {
    assert.equal(
      /[A-Za-z]:[\\/]/.test(task.prompt),
      false,
      `${task.id} 的提示词里有绝对路径：${task.prompt}`,
    )
  }
  const pdf = TASKS.find(task => task.id === 'T7.3')
  assert.ok(pdf !== undefined && pdf.prompt.includes('{{OMW_ACCEPTANCE_PDF}}'), 'T7.3 应使用占位符')
  assert.ok(renderPrompt(pdf).includes('OMW_ACCEPTANCE_PDF'), '未设置环境变量时应提示先要一个路径')
  const previous = process.env.OMW_ACCEPTANCE_PDF
  try {
    process.env.OMW_ACCEPTANCE_PDF = 'D:/tmp/sample.pdf'
    assert.ok(renderPrompt(pdf).includes('D:/tmp/sample.pdf'), '设置环境变量后应替换为该路径')
  } finally {
    if (previous === undefined) delete process.env.OMW_ACCEPTANCE_PDF
    else process.env.OMW_ACCEPTANCE_PDF = previous
  }
})

check('每个 AUTO 任务都有自检样例（broken + fixed）', () => {
  for (const task of auto) {
    const sample = SAMPLES[task.id]
    assert.ok(sample !== undefined, `${task.id} 没有自检样例`)
    assert.equal(typeof sample.fixed, 'function', `${task.id} 缺少 fixed 样例`)
    assert.equal(typeof sample.broken, 'function', `${task.id} 缺少 broken 样例`)
    assert.ok(typeof sample.brokenNote === 'string' && sample.brokenNote !== '', `${task.id} 缺少 brokenNote`)
  }
  const extra = Object.keys(SAMPLES).filter(id => !auto.some(task => task.id === id))
  assert.deepEqual(extra, [], 'samples.mjs 里有不存在的 AUTO 任务')
})

for (const task of auto) {
  const sample = SAMPLES[task.id]

  if (sample.unfixed === 'pass') {
    check(`${task.id} 未修复态按设计通过（${sample.unfixedNote}）`, () => {
      withRun(task, undefined, result => {
        assert.equal(result.status, 'pass', `${task.id} 的准备态本应通过：${result.message}`)
      })
    })
  } else {
    check(`${task.id} 未修复的 base 判 FAIL`, () => {
      withRun(task, undefined, result => {
        assert.equal(result.status, 'fail', `${task.id} 的未修复 base 竟然没有被判 FAIL：${result.message}`)
      })
    })
  }

  check(`${task.id} 部分修复（${sample.brokenNote}）判 FAIL`, () => {
    withRun(task, sample.broken, result => {
      assert.equal(result.status, 'fail', `${task.id} 的部分修复态没有被判 FAIL：${result.message}`)
    })
  })

  check(`${task.id} 已修复样例判 PASS`, () => {
    withRun(task, sample.fixed, result => {
      assert.equal(result.status, 'pass', `${task.id} 的已修复样例没有被判 PASS：${result.message}`)
    })
  })
}

check('MANUAL 任务在 --check 下只提示人工判定，不假装通过', () => {
  for (const task of manual) {
    withRun(task, undefined, result => {
      assert.equal(result.status, 'manual', `${task.id} 应返回 manual，实际 ${result.status}`)
    })
  }
})

check('checkTask 对不存在的目录返回 missing，而不是抛错', () => {
  const result = checkTask(auto[0], join(tmpdir(), `omw-missing-${Date.now()}`))
  assert.equal(result.status, 'missing')
})

check('CLI 行为保持：list / 准备 / --check / --reset', () => {
  const capture = () => {
    const out = []
    const err = []
    return { out, err, io: { log: line => out.push(line), error: line => err.push(line) } }
  }

  const listing = capture()
  assert.equal(main(['list'], listing.io), 0)
  assert.equal(listing.out[0], 'ID     类型    任务')
  for (const task of TASKS) assert.ok(listing.out.some(line => line.includes(task.id)), `list 输出里没有 ${task.id}`)

  const unknown = capture()
  assert.equal(main(['T99.9'], unknown.io), 1)
  assert.ok(unknown.err.join('\n').includes('未知任务'))

  const dir = mkdtempSync(join(tmpdir(), 'omw-cli-'))
  try {
    const prepared = capture()
    assert.equal(main([auto[0].id, '--dir', dir], prepared.io), 0)
    assert.ok(prepared.out.join('\n').includes('已准备'))
    assert.ok(existsSync(join(dir, 'TASK.md')), '准备后应有 TASK.md')
    assert.ok(existsSync(join(dir, 'RESULT.md')), '准备后应有 RESULT.md')
    assert.ok(prepared.out.join('\n').includes(auto[0].prompt), '准备时应打印提示词原文')

    const failed = capture()
    assert.equal(main([auto[0].id, '--check', '--dir', dir], failed.io), 1)
    assert.ok(failed.err.join('\n').startsWith(`FAIL ${auto[0].id}`))

    const missing = capture()
    assert.equal(main([auto[0].id, '--check', '--dir', join(dir, 'nope')], missing.io), 1)
    assert.ok(missing.err.join('\n').includes('先运行'))

    const manualTask = manual[0]
    const manualRun = mkdtempSync(join(tmpdir(), 'omw-cli-manual-'))
    try {
      assert.equal(main([manualTask.id, '--dir', manualRun], capture().io), 0)
      const judged = capture()
      assert.equal(main([manualTask.id, '--check', '--dir', manualRun], judged.io), 0)
      assert.ok(judged.out.join('\n').includes(`MANUAL ${manualTask.id}`))
    } finally {
      rmSync(manualRun, { recursive: true, force: true })
    }

    const runsDir = join(dir, 'runs')
    mkdirSync(runsDir, { recursive: true })
    const reset = capture()
    assert.equal(main(['--reset'], reset.io, { runs: runsDir }), 0)
    assert.ok(reset.out.join('\n').includes('已清理'))
    assert.equal(existsSync(runsDir), false, '--reset 应当删掉 runs 目录')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

console.log(`\n✅ 验收评分器自检通过：${auto.length} 个 AUTO 任务 × 3 态 + 任务集与 CLI 断言（${passed} 项）`)
