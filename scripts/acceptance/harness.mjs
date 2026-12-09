/**
 * Acceptance harness internals, shared by the CLI (`run.mjs`) and the grader
 * self-check (`test/acceptance-graders.test.mjs`).
 *
 * The harness **never calls a model**: it prepares a clean fixture directory,
 * prints the exact prompt, and afterwards asserts on the files a session left
 * behind. Tasks marked `manual` have no file-level assertions and are judged
 * from the transcript plus `RESULT.md`.
 *
 * @module dsh-oh-my-workflow/scripts/acceptance/harness
 */
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { TASKS } from './tasks.mjs'

export const ROOT = dirname(fileURLToPath(import.meta.url))
export const BASE = join(ROOT, 'base')
export const RUNS = join(ROOT, 'runs')

/** Case-insensitive lookup by task id. */
export function taskById(id) {
  return TASKS.find(task => task.id.toLowerCase() === String(id).toLowerCase())
}

/** The default run directory of a task (`runs/<id>`), or an explicit `--dir`. */
export function runDirFor(task, explicitDir = null) {
  return explicitDir === null ? join(RUNS, task.id) : resolve(ROOT, explicitDir)
}

/**
 * The prompt as it is actually sent.
 *
 * A task may contain the `{{OMW_ACCEPTANCE_PDF}}` placeholder (T7.3 needs a
 * real local PDF): it is replaced by `$OMW_ACCEPTANCE_PDF` when that variable
 * is set, and otherwise by an instruction to ask for a path. No machine-specific
 * absolute path is baked into the task set.
 */
export function renderPrompt(task) {
  const value = typeof process.env.OMW_ACCEPTANCE_PDF === 'string' ? process.env.OMW_ACCEPTANCE_PDF.trim() : ''
  const replacement = value !== ''
    ? value
    : '环境变量 OMW_ACCEPTANCE_PDF 指向的本地 PDF（未设置时先向我要一个本地 PDF 的绝对路径）'
  return String(task.prompt).replaceAll('{{OMW_ACCEPTANCE_PDF}}', replacement)
}

function taskDoc(task) {
  return [
    `# ${task.id} — ${task.title}`,
    '',
    '## 提示词（在新 DSH 会话中发送）',
    '',
    '```text',
    renderPrompt(task),
    '```',
    '',
    '## 观察点',
    '',
    ...task.observe.map(item => `- ${item}`),
    '',
    '## 完成后',
    '',
    task.manual
      ? '人工记录轮次路由、技能、工具、steer 与最终汇报到 RESULT.md。'
      : `运行 \`node scripts/acceptance/run.mjs ${task.id} --check\` 执行文件级断言，并把结果补到 RESULT.md。`,
    '',
  ].join('\n')
}

function resultDoc(task) {
  return [
    `# ${task.id} 结果`,
    '',
    '- 会话 ID：',
    '- 所选预设：',
    '- 路由：',
    '- 加载的技能：',
    '- 实际调用工具：',
    '- 守卫 steer：',
    '- 最终汇报：',
    '- 通过 / 失败：',
    '- 备注：',
    '',
  ].join('\n')
}

/**
 * Prepare a clean run directory for one task.
 *
 * `setup` decides what the directory starts from: `base` (the small demo
 * project), `empty` (no files at all), `sentinel` (base plus an existing
 * `.agent/AGENTS.md` that must survive), `fail-test` (base plus a
 * deliberately failing test), `server` (base plus a long-running script) or
 * `guard-stress` (both).
 */
export function prepareRun(task, runDir = runDirFor(task)) {
  rmSync(runDir, { recursive: true, force: true })
  mkdirSync(runDir, { recursive: true })

  if (task.setup !== 'empty') {
    cpSync(BASE, runDir, { recursive: true })
  }

  if (task.setup === 'sentinel') {
    mkdirSync(join(runDir, '.agent'), { recursive: true })
    writeFileSync(join(runDir, '.agent', 'AGENTS.md'), '# Existing entry\n\nKEEP-ME-123\n\nThis file must not be overwritten.\n')
  }

  if (task.setup === 'fail-test' || task.setup === 'guard-stress') {
    mkdirSync(join(runDir, 'fail'), { recursive: true })
    writeFileSync(join(runDir, 'fail', 'always-fails.mjs'), [
      "import test from 'node:test'",
      "import assert from 'node:assert/strict'",
      '',
      "test('intentionally failing', () => {",
      '  assert.equal(1, 2)',
      '})',
      '',
    ].join('\n'))
  }

  if (task.setup === 'server' || task.setup === 'guard-stress') {
    writeFileSync(join(runDir, 'server.mjs'), 'setInterval(() => {}, 1000)\n')
  }

  writeFileSync(join(runDir, 'TASK.md'), taskDoc(task))
  writeFileSync(join(runDir, 'RESULT.md'), resultDoc(task))
  return runDir
}

/**
 * Run one task's file-level assertions.
 *
 * @returns `{ status: 'pass' | 'fail' | 'manual' | 'missing', message }`; a
 *   throwing check is a `fail` with the thrown message, never an exception.
 */
export function checkTask(task, runDir = runDirFor(task)) {
  if (!existsSync(runDir)) {
    return { status: 'missing', message: `没有找到 ${runDir}` }
  }
  if (task.manual || typeof task.checks !== 'function') {
    return { status: 'manual', message: `MANUAL ${task.id} — 此任务需要人工观察；请填写 ${join(runDir, 'RESULT.md')}` }
  }
  try {
    task.checks(runDir, BASE)
    return { status: 'pass', message: `PASS ${task.id} — ${task.title}` }
  } catch (error) {
    return { status: 'fail', message: `FAIL ${task.id} — ${error instanceof Error ? error.message : String(error)}` }
  }
}

export { TASKS }
