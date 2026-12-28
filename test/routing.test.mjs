/**
 * Routing checks for the three-tier ceiling-bounded workflow route.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = path => readFileSync(join(ROOT, path), 'utf8')
const route = read('preset/skills/wf-route/SKILL.md')
const engineering = read('preset/skills/wf-engineering/SKILL.md')
const persona = read('preset/agent.cordis.yml')
const behavior = read('preset/behavior.mjs')
const tierCapModule = read('preset/tier-cap.mjs')
const personaBody = persona.split('\n').filter(line => !/^\s*#/.test(line)).join('\n')

let passed = 0
const check = (label, fn) => {
  fn()
  console.log(`  ok  ${label}`)
  passed += 1
}

check('wf-route frontmatter and trigger description', () => {
  assert.match(route, /^---\nname: wf-route\n/m)
  assert.match(route, /description: "Workflow 三档上限路由/)
  assert.match(route, /Use when/)
})

check('ceiling is an upper bound, not a single forced tier', () => {
  assert.match(route, /上限，不是唯一档位/)
  assert.match(route, /\| 快速 \| 快速（仅此一档）/)
  assert.match(route, /\| 标准（默认） \| 快速、标准/)
  assert.match(route, /简单任务仍走快速/)
})

check('quick tier directly executes without plans or grilling', () => {
  assert.match(route, /不做任何计划、不拷问澄清/)
  assert.match(route, /直接修改并验证/)
  assert.match(route, /不建任何过程文档/)
})

check('standard tier grills to focus without detailed plan documents', () => {
  assert.match(route, /轻量拷问聚焦需求/)
  assert.match(route, /不落实详细计划文档/)
  assert.match(route, /plans\/.*specs\/.*tickets\//s)
})

check('deep tier uses native workflow_plan and exit_plan_mode review, not plans folder', () => {
  assert.match(route, /workflow_plan/)
  assert.match(route, /exit_plan_mode/)
  assert.match(route, /原生计划评审卡/)
  assert.match(route, /不自动写/)
  assert.match(route, /用户点「批准」|点「批准」/)
  assert.match(route, /导出最近计划为 .md/)
  assert.doesNotMatch(route, /落盘到 `plans\//)
})

check('long task is an orthogonal branch and quick creates no process docs', () => {
  assert.match(route, /长任务是正交分支/)
  assert.match(route, /st-ledger/)
  assert.match(route, /st-context-reset/)
  assert.match(route, /快速档不创建 PROGRESS、ledger、plans/)
})

check('persona carries the ceiling rules and three tier labels', () => {
  assert.match(persona, /wf-route/)
  assert.match(persona, /档位上限/)
  assert.match(persona, /快速档/)
  assert.match(persona, /标准档/)
  assert.match(persona, /深入档/)
  assert.match(persona, /tier-cap\.mjs/)
  assert.doesNotMatch(personaBody, /compaction\.mjs/)
  assert.doesNotMatch(personaBody, /dsh-workflow-ptc|dsh-tool-workflow|dsh-tool-ralph|workflowEngine/)
  assert.doesNotMatch(personaBody, /dsh-ops|ops-integration/)
})

check('complex tasks route to subagent delegation, never retired workflow tool', () => {
  assert.match(route, /多 agent 协作/)
  assert.match(route, /subagent_fork/)
  assert.match(route, /并行/)
  assert.doesNotMatch(route, /`workflow`：/)
  assert.match(persona, /subagent_fork/)
  assert.doesNotMatch(persona, /大批量扇出用 workflow/)
  assert.match(engineering, /委派/)
})

check('preset compaction group keeps manual compact and disables auto compaction', () => {
  assert.equal(existsSync(join(ROOT, 'preset/compaction.mjs')), false)
  assert.match(persona, /name: '@deepseek-ai\/dsh-compaction-basic'\n\s+config:\n\s+auto: false/)
  assert.match(persona, /name: '@deepseek-ai\/dsh-command-compact'/)
  assert.match(tierCapModule, /systemPrompt\.context/)
  assert.match(tierCapModule, /tools\.guard/)
})

check('behavior contract keeps finish-in-one-turn, honesty and plan-mode yield', () => {
  assert.match(behavior, /信息足够就动手/)
  assert.match(behavior, /一轮之内做完/)
  assert.match(behavior, /标准档不写详细计划文档/)
  assert.match(behavior, /深入档走原生计划评审/)
  assert.match(behavior, /plan:policy/)
  assert.match(behavior, /interpolate: false/)
  assert.match(behavior, /SECTION_NAME = 'workflow:behavior'/)
  const order = behavior.match(/BEHAVIOR_ORDER = (-?\d+)/)
  assert.ok(order !== null && Number(order[1]) < 500)
})

check('plan mode policy keeps official 0.4 recommendation wording', () => {
  assert.match(persona, /Make the plan decision-complete: state the goal and success criteria/)
  assert.match(persona, /Include only your recommended approach|implementation begins only in a later step after approval/)
})

check('parallel mutating subagents isolate in worktrees and recall prior sessions', () => {
  assert.match(route, /worktree/)
  assert.match(persona, /worktree/)
  assert.match(route, /只让一个子代理动文件/)
  assert.match(route, /session_search/)
  assert.match(persona, /session_search/)
})

check('handoff skill writes a handoff document, not a compression summary', () => {
  const handoff = read('preset/skills/handoff/SKILL.md')
  assert.doesNotMatch(handoff, /压缩成/)
  assert.match(handoff, /\.agent\/workflow\/handoff\/handoff-<task-slug>\.md/)
  assert.match(handoff, /open a new session/)
})

console.log(`\n${passed} checks passed`)
