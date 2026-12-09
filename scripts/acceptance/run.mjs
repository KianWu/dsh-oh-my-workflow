#!/usr/bin/env node
/**
 * Acceptance harness CLI for the Workflow preset.
 *
 *   node scripts/acceptance/run.mjs list
 *   node scripts/acceptance/run.mjs T1.1              # prepare runs/T1.1, print the prompt + checklist
 *   node scripts/acceptance/run.mjs T1.1 --check      # run post-task file checks
 *   node scripts/acceptance/run.mjs T1.1 --check --dir runs/T2.1
 *   node scripts/acceptance/run.mjs T6.1 --dir runs/T1.1
 *   node scripts/acceptance/run.mjs --reset           # delete all prepared runs
 *
 * The model task itself runs in a new DSH session whose working directory is
 * the prepared `runs/<id>` folder. **This harness never calls the model**: it
 * prepares a clean fixture, prints the exact prompt, and checks the files left
 * behind. Tasks marked MANUAL are judged from the chat transcript and
 * `runs/<id>/RESULT.md`.
 *
 * `main()` is exported and returns an exit code instead of calling
 * `process.exit`, so `test/acceptance-graders.test.mjs` can exercise the same
 * code path in-process (spawning a child is not available in every sandbox).
 */
import { rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { RUNS, TASKS, checkTask, prepareRun, renderPrompt, runDirFor, taskById } from './harness.mjs'

const DEFAULT_IO = { log: console.log, error: console.error }

/**
 * @param argv - arguments after the script name.
 * @param io - `{ log, error }` sinks; defaults to the console.
 * @param paths - `{ runs }`; the directory `--reset` deletes.
 * @returns the process exit code.
 */
export function main(argv, io = DEFAULT_IO, paths = { runs: RUNS }) {
  if (argv.includes('--reset')) {
    rmSync(paths.runs, { recursive: true, force: true })
    io.log(`已清理 ${paths.runs}`)
    return 0
  }

  if (argv.length === 0 || argv[0] === 'list' || argv[0] === '--list') {
    io.log('ID     类型    任务')
    for (const task of TASKS) {
      io.log(`${task.id.padEnd(6)} ${task.manual ? 'MANUAL' : 'AUTO  '}  ${task.title}`)
    }
    return 0
  }

  const task = taskById(argv[0])
  if (task === undefined) {
    io.error(`未知任务：${argv[0]}。先运行 node scripts/acceptance/run.mjs list`)
    return 1
  }

  const dirIndex = argv.indexOf('--dir')
  const explicitDir = dirIndex >= 0 ? argv[dirIndex + 1] : null

  if (argv.includes('--check')) {
    const runDir = runDirFor(task, explicitDir)
    const result = checkTask(task, runDir)
    if (result.status === 'pass') {
      io.log(result.message)
      return 0
    }
    if (result.status === 'manual') {
      io.log(result.message)
      for (const item of task.observe) io.log(`  - ${item}`)
      return 0
    }
    if (result.status === 'missing') {
      io.error(`${result.message}，先运行：node scripts/acceptance/run.mjs ${task.id}`)
      return 1
    }
    io.error(result.message)
    return 1
  }

  const runDir = prepareRun(task, runDirFor(task, explicitDir))
  io.log(`已准备：${runDir}`)
  io.log('')
  io.log('1. 在 DSH 新建会话，工作目录设为：')
  io.log(`   ${runDir}`)
  io.log('2. 选择 Workflow 预设，发送提示词：')
  io.log('')
  io.log('```text')
  io.log(renderPrompt(task))
  io.log('```')
  io.log('')
  io.log('3. 观察：')
  for (const item of task.observe) io.log(`   - ${item}`)
  io.log('')
  if (task.manual) io.log('该任务为人工判定：把结论写入 RESULT.md。')
  else io.log(`完成后运行：node scripts/acceptance/run.mjs ${task.id} --check`)
  return 0
}

const invokedDirectly = process.argv[1] !== undefined
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (invokedDirectly) {
  process.exit(main(process.argv.slice(2)))
}
