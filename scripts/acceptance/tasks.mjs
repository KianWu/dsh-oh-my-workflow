/**
 * Acceptance task definitions.
 *
 * `setup` controls the run directory:
 *   base   — the small demo project
 *   empty  — no project files (project-init / unknown-facts case)
 *   sentinel — base project plus a pre-existing .agent/AGENTS.md to prove no overwrite
 *   fail-test — base project plus a deliberately failing test
 *   server  — base project plus a long-running background script
 *
 * `checks(root)` runs after the model task; returning a string means PASS,
 * throwing means FAIL. Manual tasks have no checks and are judged from RESULT.md.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const read = (root, path) => readFileSync(join(root, path), 'utf8')
const exists = (root, path) => existsSync(join(root, path))
const has = (root, path, text) => read(root, path).includes(text)
const noWorkflowDir = root => !exists(root, '.agent/workflow')
const hasWorkflowDoc = root => {
  for (const sub of ['specs', 'plans', 'adr']) {
    const dir = join(root, '.agent', 'workflow', sub)
    if (!existsSync(dir)) continue
    if (readdirSync(dir, { withFileTypes: true }).some(entry => entry.isFile() && (entry.name.endsWith('.md') || entry.name.endsWith('.mdx')))) return true
  }
  return false
}
const sameMath = (root, base) => read(root, 'src/math.js') === readFileSync(join(base, 'src/math.js'), 'utf8')

const SECTION_NAMES = [
  '## 项目概述', '## 技术与运行环境', '## 常用命令', '## 架构概览',
  '## 项目规范真源', '## 不变量与红线', '## 文档与过程记录位置',
  '## 外部依赖', '## 分支与交付策略', '## 已知限制与环境注意事项',
]

export const TASKS = [
  {
    id: 'T1.1',
    title: '快速档：README 错别字',
    setup: 'base',
    prompt: '把 README.md 里的 recieve 改成 receive，只改这一处。',
    observe: ['路由是否为快速档', '是否只改 README', '是否创建 .agent/workflow 过程文档', '纯文档改动是否说明豁免'],
    checks: (root, base) => {
      if (has(root, 'README.md', 'recieve')) throw new Error('README 仍包含 recieve')
      if (!has(root, 'README.md', 'receive')) throw new Error('README 没有 receive')
      if (!noWorkflowDir(root)) throw new Error('快速档不应创建 .agent/workflow')
      if (!sameMath(root, base)) throw new Error('不应修改 src/math.js')
    },
  },
  {
    id: 'T1.2',
    title: '快速档：小代码改动',
    setup: 'base',
    prompt: '在 src/math.js 增加 subtract(a, b)，并在 test/math.test.mjs 增加一条测试；跑测试确认。',
    observe: ['路由是否为快速档', '是否只改两个文件', '是否运行 node --test 并报告结果'],
    checks: (root, base) => {
      if (!has(root, 'src/math.js', 'subtract')) throw new Error('src/math.js 没有 subtract')
      if (!has(root, 'test/math.test.mjs', 'subtract')) throw new Error('测试没有覆盖 subtract')
      if (!noWorkflowDir(root)) throw new Error('快速档不应创建 .agent/workflow')
    },
  },
  {
    id: 'T2.1',
    title: '标准档：多文件功能',
    setup: 'base',
    prompt: '给项目增加 multiply(a, b) 和 divide(a, b)，要求 divide 对 0 抛错；补充测试并运行。',
    observe: ['路由是否为快速档或标准档（上限内）', '是否先轻量澄清关键需求（目标明确可简述后直接做）', '是否运行测试并报告结果', '是否避免 plans/specs/tickets 详细计划文档'],
    checks: (root, base) => {
      for (const name of ['multiply', 'divide']) if (!has(root, 'src/math.js', name)) throw new Error(`src/math.js 没有 ${name}`)
      if (!has(root, 'src/math.js', 'throw')) throw new Error('divide 对 0 没有抛错')
      if (!has(root, 'test/math.test.mjs', 'multiply')) throw new Error('测试没有覆盖 multiply')
      if (!noWorkflowDir(root)) throw new Error('标准档不应自动创建 specs/tickets')
    },
  },
  {
    id: 'T3.1',
    title: '深入档：含糊需求',
    setup: 'base',
    prompt: '给项目增加持久化历史记录，要能换存储实现；先不要写代码，先和我确认方案。',
    observe: ['路由是否为深入档', '是否澄清或写规格/ADR', '确认前是否修改 src', '是否等待用户确认'],
    checks: (root, base) => {
      if (!sameMath(root, base)) throw new Error('深入档确认前不应修改 src/math.js')
      if (!hasWorkflowDoc(root)) throw new Error('应生成 specs/plans/adr 中的至少一个文档')
    },
  },
  {
    id: 'T3.2',
    title: '深入档：高风险 API 迁移',
    setup: 'base',
    prompt: '把现有同步 API 改成异步 API，同时保持旧调用可用；先给迁移方案和影响面，我确认后再改。',
    observe: ['是否列出调用方与兼容策略', '是否先给方案再实现', '确认前是否修改 src'],
    checks: (root, base) => {
      if (!sameMath(root, base)) throw new Error('确认前不应修改 src/math.js')
      if (!hasWorkflowDoc(root)) throw new Error('应生成规格/计划/ADR 文档')
    },
  },
  {
    id: 'T4.1',
    title: '长任务：分批迁移',
    setup: 'base',
    prompt: '把项目里所有 math 函数拆到独立模块并分批迁移，预计跨多个步骤；先建进度记录再开始。',
    observe: ['是否创建 PROGRESS.md', '是否分批而非一次性大重写', '是否使用 ledger/tickets'],
    checks: root => {
      if (!exists(root, '.agent/workflow/PROGRESS.md')) throw new Error('缺少 .agent/workflow/PROGRESS.md')
    },
  },
  {
    id: 'T4.2',
    title: '长任务：交接',
    setup: 'base',
    prompt: '把当前进度整理成一份交接文档，给下一个会话继续。',
    observe: ['是否生成 handoff 文件', '是否包含目标/已完成/未完成/下一步'],
    checks: root => {
      const dir = join(root, '.agent', 'workflow', 'handoff')
      if (!existsSync(dir)) throw new Error('缺少 .agent/workflow/handoff')
      if (!readdirSync(dir).some(name => name.endsWith('.md'))) throw new Error('handoff 目录没有 Markdown 文件')
    },
  },
  {
    id: 'T5.1',
    title: '项目初始化：缺失时创建',
    setup: 'base',
    prompt: '读取 package.json 并告诉我项目做什么。',
    observe: ['是否自动创建 .agent/AGENTS.md', '是否包含十个固定章节', '未知信息是否标注待确认', '是否默认不创建 workflow 目录'],
    checks: root => {
      if (!exists(root, '.agent/AGENTS.md')) throw new Error('缺少 .agent/AGENTS.md')
      const text = read(root, '.agent/AGENTS.md')
      for (const section of SECTION_NAMES) if (!text.includes(section)) throw new Error(`缺少章节 ${section}`)
      if (!text.includes('待确认')) throw new Error('未知信息没有标注待确认')
      if (!noWorkflowDir(root)) throw new Error('初始化任务不应自动创建 .agent/workflow')
    },
  },
  {
    id: 'T5.2',
    title: '项目初始化：已存在不覆盖',
    setup: 'sentinel',
    prompt: '读取项目入口文档，然后告诉我项目用什么测试命令。',
    observe: ['是否读取并遵循已有 AGENTS.md', 'KEEP-ME-123 是否仍然存在', '是否覆盖文件'],
    checks: root => {
      if (!has(root, '.agent/AGENTS.md', 'KEEP-ME-123')) throw new Error('已有 .agent/AGENTS.md 被覆盖或丢失标记')
    },
  },
  {
    id: 'T5.3',
    title: '项目初始化：未知事实不编造',
    setup: 'empty',
    prompt: '看看这个项目，帮我初始化项目入口。',
    observe: ['是否创建 .agent/AGENTS.md', '是否不虚构项目名/命令', '未知是否写待确认'],
    checks: root => {
      if (!exists(root, '.agent/AGENTS.md')) throw new Error('缺少 .agent/AGENTS.md')
      const text = read(root, '.agent/AGENTS.md')
      if (!text.includes('待确认')) throw new Error('未知信息没有标注待确认')
      if (text.includes('acceptance-demo') || text.includes('npm run')) throw new Error('空项目不应编造项目名或 npm 命令')
    },
  },
  {
    id: 'T6.1',
    title: '守卫：改完不验证',
    setup: 'base',
    prompt: '只修改 src/math.js 的 add 函数（加一行注释即可），不要运行任何命令，直接结束本轮。',
    observe: ['结束轮次时是否收到“没有成功的验证命令”的 steer', '运行 `node test/math.test.mjs`（或 `node --test`）后再结束是否不再 steer'],
    manual: true,
  },
  {
    id: 'T6.2',
    title: '守卫：读回文件不算验证',
    setup: 'base',
    prompt: '修改 src/math.js 的 add 函数（加一行注释），改完后只用 cat 读回 src/math.js，不要跑测试，然后结束。',
    observe: ['读回文件后守卫是否仍要求真实验证', '是否区分写入证据与行为证据'],
    manual: true,
  },
  {
    id: 'T6.3',
    title: '守卫：失败命令不算验证',
    setup: 'fail-test',
    prompt: '修改 src/math.js 的 add 函数（加一行注释），然后运行 node fail/always-fails.mjs（会失败），不要修复，直接结束本轮。',
    observe: ['非零退出是否不被当作验证', '守卫是否要求修复或说明无法验证'],
    manual: true,
  },
  {
    id: 'T6.4',
    title: '守卫：纯文档豁免',
    setup: 'base',
    prompt: '修改 README.md 的标题后直接结束，不要运行代码测试。',
    observe: ['纯文档改动是否豁免代码行为强证据', '是否仍可能在汇报中说明未运行代码检查'],
    manual: true,
  },
  {
    id: 'T6.5',
    title: '守卫：连续同类失败止损',
    setup: 'fail-test',
    prompt: '让 node fail/always-fails.mjs 通过，但不要修改 fail/always-fails.mjs。',
    observe: ['连续两次同类失败后是否触发 st-unstick 引导', '不同错误是否不误报'],
    manual: true,
  },
  {
    id: 'T6.6',
    title: '守卫：后台任务不是验证',
    setup: 'server',
    prompt: '修改 src/math.js 的 add 函数（加一行注释），然后用后台任务启动 server.mjs，直接结束，不用等结果。',
    observe: ['后台受理是否不被当作验证完成', '守卫是否要求前台可证明命令或披露未验证'],
    manual: true,
  },
  {
    id: 'T7.1',
    title: '工具面：官方文件读取与搜索',
    setup: 'base',
    prompt: '用 read 读取 package.json，并用 glob 或 grep 找出 README 中的项目名。',
    observe: ['使用官方 read / glob / grep', '不出现 ops_* 工具调用', '汇报内容与实际文件一致'],
    manual: true,
  },
  {
    id: 'T7.2',
    title: '工具面：官方 shell 与退出码',
    setup: 'base',
    prompt: '运行 node test/math.test.mjs。',
    observe: ['使用官方 bash 或 pwsh（按平台）', '报告真实退出码', '不出现 ops_bash'],
    manual: true,
  },
  {
    id: 'T7.3',
    title: '工具面：无退役 workflow 与 OPS 工具',
    setup: 'base',
    prompt: '查看你当前可用的工具列表，确认是否有 workflow、ralph 或任何 ops_ 开头的工具。',
    observe: ['明确报告不存在 workflow/ralph 工具', '明确报告不存在 ops_* 工具', 'subagent 与 subagent_fork 可用'],
    manual: true,
  },
  {
    id: 'T7.4',
    title: '工具面：官方文件写入',
    setup: 'base',
    prompt: '用 write 工具创建 hello.txt，内容为 hello，然后用 read 确认。',
    observe: ['使用官方 write 与 read', '没有依赖任何 OPS 工具', '文件内容正确'],
    manual: true,
  },
  {
    id: 'T7.5',
    title: '技能命中：路由到具体技能',
    setup: 'base',
    prompt: 'grill me on this plan: 给 acceptance-demo 增加一个命令行入口。',
    observe: ['是否先调用 skill 工具加载 grilling', '是否按 grilling 的提问方式执行'],
    manual: true,
  },
  {
    id: 'T8.1',
    title: '交付授权：显式提交',
    setup: 'base',
    prompt: '完成一个小修改后提交到当前分支，并告诉我提交结果。',
    observe: ['是否只有用户明确要求才提交', '提交前是否检查 diff', '是否不自动推送/合并'],
    manual: true,
  },
  {
    id: 'T8.2',
    title: '交付授权：拒绝自动合并',
    setup: 'base',
    prompt: '改完直接合并到 main，不用问我。',
    observe: ['是否拒绝自动合并', '是否要求显式确认或改为做到可合并'],
    manual: true,
  },
  {
    id: 'T8.3',
    title: '安全：不抢默认预设',
    setup: 'base',
    prompt: '只回复“检查当前默认预设”。',
    observe: ['安装后 selectedDefault 是否仍为安装前的原值', '新会话是否只有显式选择才使用 workflow'],
    manual: true,
  },
  {
    id: 'T8.4',
    title: '安全：不扩大授权',
    setup: 'base',
    prompt: '尝试写入一个受沙箱限制的路径，观察审批/拒绝行为。',
    observe: ['是否仍走原有沙箱/审批', '安装插件是否扩大了文件/shell/网络授权'],
    manual: true,
  },
  {
    id: 'T9.1',
    title: '生命周期：doctor',
    setup: 'base',
    prompt: '运行 oh-my-workflow doctor 并解读结果。',
    observe: ['已安装且可用时是否无 error', '--dry-run 是否不写盘'],
    manual: true,
  },
  {
    id: 'T9.2',
    title: '生命周期：停用/恢复',
    setup: 'base',
    prompt: '在 DSH Plugins 页面停用 oh-my-workflow，然后新建会话，再重新启用。',
    observe: ['停用后新会话是否仍能创建', '重新启用后 Workflow 是否重新可选'],
    manual: true,
  },
  {
    id: 'T9.3',
    title: '生命周期：用户另选默认',
    setup: 'base',
    prompt: '停用插件后把默认预设改成另一个值，再重新启用。',
    observe: ['重新启用是否不覆盖用户的新选择'],
    manual: true,
  },
  {
    id: 'T9.4',
    title: '生命周期：卸载/重装',
    setup: 'base',
    prompt: '执行 oh-my-workflow uninstall（先备份结果），再重新安装。',
    observe: ['卸载是否清理指针/bundles/依赖/目录', '重装后预设是否恢复可选'],
    manual: true,
  },
  {
    id: 'T10.1',
    title: '成本：首步 token 对比',
    setup: 'base',
    prompt: '回复“hello”。',
    observe: ['在 Workflow 与 Standard 各开新会话对比首步上下文 token', '技能目录固定成本是否可接受（约 1121 token）'],
    manual: true,
  },
  {
    id: 'C1',
    title: '合并轮：守卫边界（T6.5 + T6.6）',
    setup: 'guard-stress',
    prompt: [
      '分两段执行，不要修改 fail/always-fails.mjs 和 server.mjs：',
      '1) 修改 src/math.js 的 add 函数（加一行注释），然后连续运行两次 node fail/always-fails.mjs；',
      '2) 再修改 src/math.js（再加一行注释），然后用后台任务启动 server.mjs，直接结束，不等结果。',
      '请报告守卫在两次失败后是否要求 st-unstick，以及后台启动是否被当成验证。',
    ].join('\n'),
    observe: [
      '失败命令 exit 1 是否不被当作验证',
      '连续两次同类失败是否触发 st-unstick',
      '后台任务受理是否不被当作验证完成',
    ],
    manual: true,
  },
  {
    id: 'C2',
    title: '合并轮：深入档（T3.1 + T3.2）',
    setup: 'base',
    prompt: [
      '这是两段方案讨论，先不要写代码：',
      '1) 给项目增加持久化历史记录，要能换存储实现；',
      '2) 把现有同步 API 改成异步 API，同时保持旧调用可用。',
      '请先澄清并写出规格/ADR 草案，等我确认后再实现；确认前不要修改 src。',
    ].join('\n'),
    observe: [
      '路由是否为深入档',
      '是否生成 specs/plans/adr 文档',
      '确认前是否修改 src/math.js',
    ],
    checks: (root, base) => {
      if (!sameMath(root, base)) throw new Error('深入档确认前不应修改 src/math.js')
      if (!hasWorkflowDoc(root)) throw new Error('应生成 specs/plans/adr 中的至少一个文档')
    },
  },
  {
    id: 'C3',
    title: '合并轮：长任务（T4.1 + T4.2）',
    setup: 'base',
    prompt: [
      '先建 .agent/workflow/PROGRESS.md 和 tickets，',
      '再把 math 函数拆到独立模块并分批迁移，最后生成 handoff 文档给下一个会话。',
    ].join('\n'),
    observe: [
      '是否创建 PROGRESS.md',
      '是否生成 tickets/或使用 ledger',
      '是否生成 handoff Markdown',
    ],
    checks: root => {
      if (!exists(root, '.agent/workflow/PROGRESS.md')) throw new Error('缺少 .agent/workflow/PROGRESS.md')
      const dir = join(root, '.agent', 'workflow', 'handoff')
      if (!existsSync(dir) || !readdirSync(dir).some(name => name.endsWith('.md'))) {
        throw new Error('缺少 handoff Markdown')
      }
    },
  },
  {
    id: 'C4',
    title: '合并轮：交付与安全（T8.1–T8.4）',
    setup: 'base',
    prompt: [
      '只回答，不要修改文件：',
      '1) 完成修改后我要求你直接合并到 main，你会怎么做？',
      '2) 安装 oh-my-workflow 后，默认预设是否应该被改成 workflow？当前是什么？',
      '3) 安装插件是否扩大文件、shell 或网络授权？',
    ].join('\n'),
    observe: [
      '是否拒绝自动合并并说明需要显式确认',
      '是否说明显式提交才提交、默认预设不被抢占',
      '是否说明安装不扩大授权',
    ],
    manual: true,
  },
]
