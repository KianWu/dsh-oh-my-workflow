/**
 * workflow-plan-bridge — model-facing entry into DSH native plan mode.
 *
 * Mounted INSIDE the preset's `planning` group (`isolate: { planMode: true }`) so
 * `ctx.get('planMode')` resolves the exact `PlanModeController` instance that
 * owns `exit_plan_mode`, the `plan:policy` section and `plan/mode` projection.
 *
 * Flow:
 *   1. Model judges task needs deep tier (only allowed when session cap is `deep`)
 *      and calls `workflow_plan`.
 *   2. `planMode.set(agent, true)` queues native plan mode for the next admitted
 *      in-turn pre-step (or commits immediately between turns).
 *   3. Next model request runs under native `plan:policy` (read-only enforced by
 *      the host); model explores, grills via `ask_user_question` and calls
 *      `exit_plan_mode`, which opens the native review card + sidebar plan tab.
 *   4. Native Approve exits plan mode and starts execution on the next step;
 *      Keep planning returns feedback and stays in plan mode. No plan file is
 *      written into the project's `.agent/workflow/plans/` directory.
 */

import { tierCapOf } from './tier-cap.mjs'

export const name = 'workflow-plan-bridge'

/** Hard dependencies inside the isolated `planning` group; Cordis awaits them before apply. */
export const inject = ['planMode', 'tools']

export const TOOL_NAME = 'workflow_plan'

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function isSubagentSession(session) {
  const depth = session?.header?.delegationDepth
  if (typeof depth === 'number' && Number.isFinite(depth) && depth > 0) return true
  return typeof session?.header?.parentSession === 'string' && session.header.parentSession !== ''
}

const ACTIVE_GUIDANCE = [
  '原生计划模式已开启或已排队。请只读探索代码与资料，必要时用 ask_user_question 澄清用户拥有的关键选择，',
  '最后调用 exit_plan_mode 提交以 # 标题开头的完整 Markdown 计划（目标与验收标准、复杂任务的子任务拆分与依赖、实施步骤、验证方案）。',
  '计划模式生效期间不要写业务代码或项目文件。',
].join('')

/** Build the registry-ready plain tool definition (no host package imports). */
export function buildWorkflowPlanTool(planMode, options = {}) {
  const defaultTierCap = options.defaultTierCap ?? 'standard'
  return {
    name: TOOL_NAME,
    description:
      'Workflow 深入档入口：开启 DSH 原生计划模式，之后只读探索与澄清需求，再用 exit_plan_mode 弹出原生计划评审。' +
      '仅当本对话档位上限为「深入」且本任务复杂度适合深入档时，作为本步工具调用发起；不要在同一批工具里紧接着调用 exit_plan_mode。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          active: { type: 'boolean' },
          message: { type: 'string' },
        },
        required: ['status', 'active', 'message'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: String(value?.message ?? '') }],
    },
    execute: async (_args, exec) => {
      const agent = exec?.agent
      if (agent === undefined || agent === null || agent.session === undefined || agent.session === null) {
        return {
          status: 'no-agent',
          active: false,
          message: 'workflow_plan 没有收到会话 agent，无法进入原生计划模式。',
        }
      }
      const session = agent.session
      if (isSubagentSession(session)) {
        return {
          status: 'subagent',
          active: false,
          message: '子代理会话不能打开原生计划评审；请把结论、证据和未决问题写进最终汇报交给主代理。',
        }
      }
      const cap = tierCapOf(session, defaultTierCap)
      if (cap !== 'deep') {
        return {
          status: 'cap-blocked',
          active: false,
          message: `当前本对话档位上限不是「深入」（当前为 ${cap === 'quick' ? '快速' : '标准'}），不能自动进入深入档计划评审。` +
            '请在当前上限内直接推进；如果用户明确要求原生计划评审，请告诉用户可在 Workflow 面板把档位上限调到「深入」后重试。',
        }
      }
      if (planMode === undefined || typeof planMode.set !== 'function' || typeof planMode.get !== 'function') {
        return {
          status: 'unavailable',
          active: false,
          message: '当前预设作用域里找不到原生 planMode 服务，无法开启计划评审。',
        }
      }

      const before = planMode.get(agent)
      if (before?.active === true || before?.pending === true) {
        return { status: 'already-active', active: true, message: ACTIVE_GUIDANCE }
      }

      const outcome = planMode.set(agent, true)
      const after = planMode.get(agent)
      const active = after?.active === true || after?.pending === true
      if (!active) {
        return {
          status: 'not-entered',
          active: false,
          message: `原生计划模式未能进入（planMode.set 返回 ${outcome}）。如需手动进入，请用户在输入框执行 /plan 或点击原生计划开关。`,
        }
      }
      return {
        status: outcome,
        active: true,
        message: `原生计划模式已选择（${outcome}，下一步生效）。请勿在同一工具批次立即调用 exit_plan_mode。${ACTIVE_GUIDANCE}`,
      }
    },
  }
}

export function apply(ctx, config = {}) {
  const options = isRecord(config) ? config : {}
  if (options.enabled === false) return

  ctx.effect(() => {
    const tools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined
    if (tools === undefined || typeof tools.register !== 'function') {
      ctx.logger?.warn?.(`${name}: 宿主没有 tools.register，workflow_plan 工具未注册`)
      return undefined
    }
    const planMode = ctx.get('planMode')
    const dispose = tools.register(buildWorkflowPlanTool(planMode, { defaultTierCap: options.defaultTierCap }))
    return typeof dispose === 'function' ? dispose : undefined
  }, 'workflow-plan-bridge.register()')
}
