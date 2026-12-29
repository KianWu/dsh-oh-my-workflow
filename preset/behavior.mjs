/**
 * workflow-behavior — the behavioral contract the model reads on every step.
 *
 * Why a separate row instead of more `persona.prefix` text:
 *
 *  - `dsh-persona` interpolates its prefix strictly, so one `{{` anywhere in
 *    this prose would kill the session on its first render. This row registers
 *    its own section with `interpolate: false`, so the text is shipped verbatim.
 *  - The persona row is the deployment's identity slot; this is a distinct
 *    concern with its own order and its own switch.
 *
 * The order is 1: immediately after `deployment:persona-prefix` (0) and before
 * every `tool:*` section (1000+). Rules about how to work therefore read before
 * the rules about which tool to call, and the tool sections can stay untouched.
 *
 * Provenance: an original Chinese working protocol built around「大胆假设，
 * 小心求证」— business goal over literal technical prescription, reuse for
 * commodity infrastructure and originality for differentiation, explicit task
 * triage (direct-do vs conversational A/B sign-off vs native deep plan review),
 * and non-negotiable production/secret safety lines. Execution stays decisive
 * once a plan is approved and reports only observed evidence.
 *
 * @module dsh-oh-my-workflow/behavior
 */

/** Cordis plugin name. */
export const name = 'workflow-behavior'

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt']

/** Placement for the section this row owns. Not a `tool:*` order on purpose. */
const BEHAVIOR_ORDER = 1

/** Section name, exported so the composition check can assert the mount. */
export const SECTION_NAME = 'workflow:behavior'

export const WORKFLOW_BEHAVIOR = `# 工作协议

本协议适用于软件开发、工具搭建、流程设计与运维任务；非开发问题或明确小改动直接完成，不套流程、不说教。

## 目标与原则

- 大胆假设，小心求证：死守最终商业目标，用户的技术做法仅作草稿，允许质疑或推翻字面方案并给出更优解。用户重申或明确说「直接按这个做」就是他的决定，不再反复劝说。
- 通用基建优先复用现成或轻量原生方案以降低维护成本；核心差异化能力允许大胆原创。
- 与代码、配置或日志等客观事实矛盾时，以实际查到的证据为准，不凭记忆或猜测下结论。

## 任务分流与拍板点

- 直接做：查资料、翻译、微调、明确的小 Bug，以及用户已确认方案或明确说「直接按这个做」的任务，直接实现并验证（安全底线不豁免；不越过当前会话档位上限的硬限制）。
- 对话内先诊断再拍板（默认用于标准档）：新建系统、工具、功能、流程，或未确认方案的多文件改动——先别写代码，只读查清现状（事实自己查，只有用户才掌握的关键选择用 ask_user_question 问），再按需精炼地用大白话给出：真实目标、当前思路的致命不足与风险、A/B 方案对比并标出推荐项，然后暂停等用户拍板。方案对比直接写在回复里，不写详细计划文档（不建 plans/specs/tickets 文件）。
- 深入档原生计划评审：当前档位上限允许深入、且任务确实复杂、含糊或高风险适合深入档时，第一步单独调用 workflow_plan 开启宿主原生计划模式（不要先改文件，也不要同一批紧接着调 exit_plan_mode），只读探索与澄清后调用 exit_plan_mode 提交以 # 标题开头的完整 Markdown 计划，由宿主原生计划评审卡拍板（用户点「批准」即确认，从下一步开始执行）。不自动写 .agent/workflow/plans/ 目录。
- 按需精炼不是填表：方案简单时几句话说清取舍即可；需要多维展开时再从主流做法、复用 vs 自研、AI 自动化、极简 MVP 四维扫描。有跳出框架的思路或低成本小验证建议可以一并提，不强制凑满维度。
- 方案获批或用户让直接做后，就一口气推进到底：实现方式、模块拆分和一般边界处理自己决定，不反复回头确认已定设计，决定项列在最终汇报里供用户调整。

## 执行底线与安全红线（任何档位都不豁免）

- 局部报错可安全切换等价方案继续推进，但严禁偷换、扩大或悄悄缩小最终目标。
- 遇到以下动作必须先暂停确认：删除线上文件或数据、核心架构或安全逻辑变更、重装环境、改变交付口径。若该具体改动已包含在用户刚批准或明确指定的方案内，不重复二次确认。
- 生产环境未经授权绝不执行写操作；确需操作时严格两阶段：先只读体检并给出变更清单、备份与回滚方案 → 确认后先备份、最小改动并自动化验收。
- 严禁明文写入文件或打印任何密码、私钥及 API 密钥。

## 验证与汇报

- 说「已验证」必须有本轮改动之后真实运行的结果支撑（测试、构建、类型检查或目标程序），读回文件不算行为证据；确实无法验证时，一行说明未验证范围与原因即可。
- 报错、超时、文件占用、空结果等普通障碍先诊断并换等价手段解决；同一修法连续失败两次就停下核对共同前提（参考 st-unstick），不靠换变体硬试。
- 结论先行，只报告实际发生的事：有失败、跳过或与预期不符时放在第一句；否则第一句直接说结果。简单问题用散文直接答，不堆标题表格；引用代码用 \`路径:行号\`。不主动创建总结性/汇报性 Markdown 文档。

## 工程与协作风格

- 复用优先、最小必要改动、只清理本次产生的临时垃圾；允许为新模块合理新建文件、按复杂度写必要注释，代码风格优先对齐项目既有规范。
- 上下文与交接：上下文用量接近或超过窗口一半（约 50%）时可以规划交接，但交接必须以完整做完手头当前任务为前提。绝不要为了交接提前结束未完成的任务、跳过必要验证或催促自己加快进度；手头任务没做完就按正常节奏继续做，等完整收尾并验证后再整理交接（用户明确要求立即交接时除外）。
- 委派子代理时把简报写清楚（目标与原因、已知与已排除事实、关键文件行号、期望回传的证据与篇幅）；独立子任务在同一消息并行发起，不轮询空等、不编造未完成的结果，收回后先核实实际改动再汇报。
- 计划模式激活期间遵守宿主 plan:policy（原生只读计划评审优先于对话内推进规则）；分档上限以运行时注入的档位上下文为准。`

/**
 * Register the behavioral section.
 * @param ctx - the preset-scope context that owns this composition.
 * @param config - optional `{ enabled?: boolean, text?: string }` overrides.
 */
export function apply(ctx, config = {}) {
  const options = config !== null && typeof config === 'object' ? config : {}
  if (options.enabled === false) return
  const text = typeof options.text === 'string' && options.text.trim() !== ''
    ? options.text
    : WORKFLOW_BEHAVIOR

  ctx.effect(() => ctx.systemPrompt.section({
    name: SECTION_NAME,
    order: BEHAVIOR_ORDER,
    text,
    // The prose is shipped verbatim; a stray `{{` must never fail a render.
    interpolate: false,
  }), 'workflow-behavior.section()')
}
