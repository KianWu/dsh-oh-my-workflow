/**
 * Routing checks for the three-tier workflow route.
 *
 * The route is a skill contract, not a runtime service: prompt text is what
 * the model reads. These assertions pin the parts that must not silently
 * disappear — each tier, the long-task branch, the quick-route documentation
 * exemption — and that the persona points at the route skill.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = path => readFileSync(join(ROOT, path), 'utf8')
const route = read('preset/skills/wf-route/SKILL.md')
const engineering = read('preset/skills/wf-engineering/SKILL.md')
const persona = read('preset/agent.cordis.yml')
const behavior = read('preset/behavior.mjs')
const compaction = read('preset/compaction.mjs')

let passed = 0
const check = (label, fn) => {
  fn()
  console.log(`  ok  ${label}`)
  passed += 1
}

check('wf-route frontmatter and trigger description', () => {
  assert.match(route, /^---\nname: wf-route\n/m)
  assert.match(route, /description: "Workflow 三档路由/)
  assert.match(route, /Use when/)
})

check('quick tier names its trigger and direct-edit behavior', () => {
  assert.match(route, /快速档/)
  assert.match(route, /目标明确、改动小、风险低/)
  assert.match(route, /直接修改并验证/)
})

check('standard tier names multi-file / visible behavior change', () => {
  assert.match(route, /标准档/)
  assert.match(route, /多文件/)
  assert.match(route, /可见行为变化/)
  assert.match(route, /简短计划/)
})

check('deep tier requires clarification, docs on disk, and a user-owned start', () => {
  assert.match(route, /深入档/)
  assert.match(route, /需求含糊/)
  assert.match(route, /高风险/)
  assert.match(route, /结构/)
  assert.match(route, /文档落盘后停在执行前/)
  assert.match(route, /由用户决定何时按文档执行/)
})

check('standard tier includes one light clarification round', () => {
  assert.match(route, /轻量澄清/)
  assert.match(route, /grilling/)
  assert.match(route, /不为问而问/)
  assert.match(route, /答案会改变做法/)
})

check('long task is an orthogonal branch, not a fourth tier', () => {
  assert.match(route, /长任务是正交分支/)
  assert.match(route, /st-ledger/)
  assert.match(route, /st-context-reset/)
})

check('quick tier creates no process documents', () => {
  assert.match(route, /快速档不创建计划、规格、工单、进度或交接文档/)
  assert.match(route, /不创建计划、规格、工单、进度或交接文档/)
})

check('route announces one line and prefers standard when unsure', () => {
  assert.match(route, /路由：/)
  assert.match(route, /不确定时选\*\*标准档\*\*/)
})

check('engineering baseline carries evidence-before-claims and stop-loss', () => {
  assert.match(engineering, /强证据/)
  assert.match(engineering, /写入证据/)
  assert.match(engineering, /同一修法连续失败两次/)
  assert.match(engineering, /解根因/)
})

check('persona points at the route skill and the main skills', () => {
  assert.match(persona, /wf-route/)
  assert.match(persona, /快速档/)
  assert.match(persona, /标准档/)
  assert.match(persona, /深入档/)
  assert.match(persona, /st-unstick/)
  assert.match(persona, /code-review/)
})

check('complex tasks route to multi-agent delegation', () => {
  assert.match(route, /多 agent 协作/)
  assert.match(route, /subagent_fork/)
  assert.match(route, /并行/)
  assert.match(route, /上下文/)
  assert.match(route, /执行阶段沿用多 agent 协作与验证纪律/)
  assert.match(persona, /多 agent 协作/)
  assert.match(persona, /subagent_fork/)
  assert.match(engineering, /委派/)
})

check('behavior contract keeps the act-dont-ask and finish-in-one-turn rules', () => {
  assert.match(behavior, /信息足够就动手/)
  assert.match(behavior, /最可能的读法/)
  assert.match(behavior, /一轮之内做完/)
  assert.match(behavior, /任务大不是先请示的理由/)
  assert.match(behavior, /只有部分环节被卡住时/)
})

check('behavior contract yields to plan mode and the host policy order', () => {
  assert.match(behavior, /plan:policy/)
  assert.match(behavior, /只探索不实现/)
  const order = behavior.match(/BEHAVIOR_ORDER = (-?\d+)/)
  assert.ok(order !== null, 'BEHAVIOR_ORDER missing')
  assert.ok(Number(order[1]) < 500, 'behavior must sort before plan:policy (order 500) so its yield clause reads as a boundary, not an afterthought')
})

check('behavior contract pins reporting honesty and code style', () => {
  assert.match(behavior, /只报告实际发生的事/)
  assert.match(behavior, /第一句说明/)
  assert.match(behavior, /默认不写注释/)
  assert.match(behavior, /三行重复好过过早抽象/)
  assert.match(behavior, /子代理简报/)
})

check('behavior contract ships verbatim and before tool sections', () => {
  assert.match(behavior, /interpolate: false/)
  const order = behavior.match(/BEHAVIOR_ORDER = (-?\d+)/)
  assert.ok(order !== null, 'BEHAVIOR_ORDER missing')
  assert.ok(Number(order[1]) < 1000, 'behavior must sort before tool:* sections')
  assert.match(behavior, /SECTION_NAME = 'workflow:behavior'/)
})

check('compaction swaps only the directive and keeps the host engine', () => {
  assert.match(compaction, /ctx\.get\('compaction'\)/)
  assert.match(compaction, /replaceTrailingCompactionInstruction/)
  assert.match(compaction, /tool result middle pruned/)
  assert.match(compaction, /所有用户消息/)
  assert.match(compaction, /extractSummaryBlocks/)
  assert.doesNotMatch(compaction, /import\('@deepseek-ai\/dsh-compaction-basic'\)/)
})

check('plan mode asks for one recommendation, not a survey', () => {
  assert.match(persona, /Include only your recommended approach/)
  assert.match(persona, /instead of a survey/)
  assert.match(persona, /describe the pattern once/)
})

// ---- 0.5.0: mechanisms that used to be prose only ----

check('deep tier moves clarification into host plan mode', () => {
  assert.match(route, /plan mode/)
  assert.match(route, /exit_plan_mode/)
  assert.match(persona, /plan mode/)
  assert.match(persona, /exit_plan_mode/)
})

check('parallel mutating subagents isolate in worktrees', () => {
  assert.match(route, /worktree/)
  assert.match(persona, /worktree/)
  assert.match(route, /只让一个子代理动文件/)
})

check('long tasks recall prior sessions before re-deriving', () => {
  assert.match(route, /session_search/)
  assert.match(persona, /session_search/)
})

check('behavior pins fresh evidence and a single continuation loop', () => {
  assert.match(behavior, /证据与续跑/)
  assert.match(behavior, /本轮最后一次改动之后/)
  assert.match(behavior, /只有一个续跑机制/)
})

check('compaction checkpoint carries workflow state and evidence freshness', () => {
  assert.match(compaction, /工作流状态/)
  assert.match(compaction, /证据有时效/)
  assert.match(compaction, /PROGRESS-<task-slug>\.md/)
})

check('st-ready no longer depends on a skill the pack does not ship', () => {
  const ready = read('preset/skills/st-ready/SKILL.md')
  assert.doesNotMatch(ready, /st-ship/)
  assert.match(ready, /explicit request/)
  assert.match(ready, /Ready/)
})

check('the decision ledger lives under .agent/workflow', () => {
  const ledger = read('preset/skills/st-ledger/SKILL.md')
  assert.match(ledger, /\.agent\/workflow\/ledger-<task-slug>\.tsv/)
  assert.doesNotMatch(ledger, /`\.st-ledger\.tsv`/)
})

check('verify loop matches the guard: foreground command, probes registered', () => {
  const verify = read('preset/skills/st-verify-loop/SKILL.md')
  assert.match(verify, /foreground/)
  assert.match(verify, /probes/)
  assert.match(verify, /verify\.json/)
})

check('project init prefers the deterministic command', () => {
  const init = read('preset/skills/wf-project-init/SKILL.md')
  assert.match(init, /dsh-oh-my-workflow init/)
  assert.match(init, /init-project\.mjs/)
})

console.log(`\n${passed} checks passed`)
