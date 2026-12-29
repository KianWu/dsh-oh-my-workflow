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

check('standard tier gives concise A/B options for sign-off without plan documents', () => {
  assert.match(route, /先只读诊断/)
  assert.match(route, /A\/B 方案对比/)
  assert.match(route, /不落实详细计划文档/)
  assert.match(route, /plans\/.*specs\/.*tickets\//s)
  assert.doesNotMatch(route, /## 路由输出/)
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

check('persona stays lean and points to behavior protocol, context and wf-route', () => {
  assert.match(persona, /wf-route/)
  assert.match(persona, /大胆假设，小心求证/)
  assert.match(persona, /工作协议/)
  assert.match(persona, /档位上限/)
  assert.doesNotMatch(personaBody, /上限为快速：|上限为标准：|上限为深入：/)
  assert.doesNotMatch(personaBody, /compaction\.mjs/)
  assert.doesNotMatch(personaBody, /dsh-workflow-ptc|dsh-tool-workflow|dsh-tool-ralph|workflowEngine/)
  assert.doesNotMatch(personaBody, /dsh-ops|ops-integration/)
})

check('complex tasks route to subagent delegation, never retired workflow tool', () => {
  assert.match(route, /多 agent 协作/)
  assert.match(route, /subagent_fork/)
  assert.match(route, /并行/)
  assert.doesNotMatch(route, /`workflow`：/)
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

check('behavior contract fuses new protocol with approved-plan momentum and safety red lines', () => {
  assert.match(behavior, /大胆假设，小心求证/)
  assert.match(behavior, /任务分流与拍板点/)
  assert.match(behavior, /执行底线与安全红线/)
  assert.match(behavior, /workflow_plan/)
  assert.match(behavior, /原生计划评审/)
  assert.match(behavior, /plan:policy/)
  assert.match(behavior, /interpolate: false/)
  assert.match(behavior, /SECTION_NAME = 'workflow:behavior'/)
  assert.doesNotMatch(behavior, /信息足够就动手|只在三种情况下交回控制权|默认不写注释/)
  const order = behavior.match(/BEHAVIOR_ORDER = (-?\d+)/)
  assert.ok(order !== null && Number(order[1]) < 500)
})

check('plan mode policy keeps official 0.4 recommendation wording', () => {
  assert.match(persona, /Make the plan decision-complete: state the goal and success criteria/)
  assert.match(persona, /Include only your recommended approach|implementation begins only in a later step after approval/)
})

check('parallel mutating subagents isolate in worktrees and recall prior sessions', () => {
  assert.match(route, /worktree/)
  assert.match(route, /只让一个子代理动文件/)
  assert.match(route, /session_search/)
})

check('handoff skill writes a handoff document, not a compression summary', () => {
  const handoff = read('preset/skills/handoff/SKILL.md')
  assert.doesNotMatch(handoff, /压缩成/)
  assert.match(handoff, /\.agent\/workflow\/handoff\/handoff-<task-slug>\.md/)
  assert.match(handoff, /open a new session/)
})

console.log(`\n${passed} checks passed`)
