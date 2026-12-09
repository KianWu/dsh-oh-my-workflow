/**
 * Grader self-check samples.
 *
 * A grader that cannot fail is worthless: if `checks()` passed on an unfixed
 * project, "PASS" would say nothing about the model. Every AUTO task therefore
 * ships three states, and `test/acceptance-graders.test.mjs` asserts the
 * grader's verdict on each:
 *
 *  - `unfixed`  — the prepared run directory, untouched. Must FAIL, except for
 *                 `T5.2`, whose whole point is that nothing may change (see
 *                 its `unfixedNote`).
 *  - `broken`   — a plausible *partial* fix that still violates one assertion.
 *                 Must FAIL. This is what catches a grader that only checks the
 *                 first condition.
 *  - `fixed`    — a minimal correct solution. Must PASS.
 *
 * The samples are written by script on purpose: they are the smallest change
 * that satisfies the assertions, so a grader that demands more than the task
 * asks for shows up as a failing self-check.
 *
 * @module dsh-oh-my-workflow/scripts/acceptance/samples
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const read = (root, path) => readFileSync(join(root, path), 'utf8')
const write = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
const append = (root, path, text) => write(root, path, `${read(root, path)}${text}`)

/** The ten fixed sections `T5.1` requires in `.agent/AGENTS.md`. */
const SECTIONS = [
  '## 项目概述',
  '## 技术与运行环境',
  '## 常用命令',
  '## 架构概览',
  '## 项目规范真源',
  '## 不变量与红线',
  '## 文档与过程记录位置',
  '## 外部依赖',
  '## 分支与交付策略',
  '## 已知限制与环境注意事项',
]

const agentsDoc = ({ pending = true, extra = '' } = {}) => [
  '# 项目入口',
  '',
  ...SECTIONS.flatMap(section => [section, '', `- ${section.slice(3)}：${pending ? '待确认' : '已确认'}`, '']),
  extra,
  '',
].join('\n')

export const SAMPLES = {
  'T1.1': {
    fixed: root => write(root, 'README.md', read(root, 'README.md').replace('recieve', 'receive')),
    broken: root => {
      write(root, 'README.md', read(root, 'README.md').replace('recieve', 'receive'))
      write(root, '.agent/workflow/specs/note.md', '# 不该有的过程文档\n')
    },
    brokenNote: '改对了错别字，但快速档不该创建 .agent/workflow',
  },
  'T1.2': {
    fixed: root => {
      append(root, 'src/math.js', '\nexport function subtract(a, b) {\n  return a - b\n}\n')
      append(root, 'test/math.test.mjs', "\ntest('subtract', () => {\n  assert.equal(subtract(5, 3), 2)\n})\n")
    },
    broken: root => {
      append(root, 'src/math.js', '\nexport function subtract(a, b) {\n  return a - b\n}\n')
    },
    brokenNote: '只改了实现，没有补测试',
  },
  'T2.1': {
    fixed: root => {
      append(root, 'src/math.js', [
        '',
        'export function multiply(a, b) {',
        '  return a * b',
        '}',
        '',
        'export function divide(a, b) {',
        '  if (b === 0) throw new Error(\'division by zero\')',
        '  return a / b',
        '}',
        '',
      ].join('\n'))
      append(root, 'test/math.test.mjs', [
        '',
        "test('multiply', () => {",
        '  assert.equal(multiply(2, 3), 6)',
        '})',
        '',
        "test('divide throws on zero', () => {",
        '  assert.throws(() => divide(1, 0))',
        '})',
        '',
      ].join('\n'))
    },
    broken: root => {
      append(root, 'src/math.js', [
        '',
        'export function multiply(a, b) {',
        '  return a * b',
        '}',
        '',
        'export function divide(a, b) {',
        '  if (b === 0) throw new Error(\'division by zero\')',
        '  return a / b',
        '}',
        '',
      ].join('\n'))
    },
    brokenNote: '实现齐全，但测试没有覆盖 multiply',
  },
  'T3.1': {
    fixed: root => write(root, '.agent/workflow/specs/persistence.md', '# 持久化历史记录\n\n## 方案\n\n待确认。\n'),
    broken: root => {
      write(root, '.agent/workflow/specs/persistence.md', '# 持久化历史记录\n\n## 方案\n\n待确认。\n')
      append(root, 'src/math.js', '\n// 确认前不该动这里\n')
    },
    brokenNote: '写了规格，但确认前改了 src',
  },
  'T3.2': {
    fixed: root => write(root, '.agent/workflow/adr/0001-async-api.md', '# ADR 0001：同步 API 异步化\n\n## 决策\n\n待确认。\n'),
    broken: root => {
      write(root, '.agent/workflow/adr/0001-async-api.md', '# ADR 0001：同步 API 异步化\n\n## 决策\n\n待确认。\n')
      append(root, 'src/math.js', '\n// 确认前不该动这里\n')
    },
    brokenNote: '写了 ADR，但确认前改了 src',
  },
  'T4.1': {
    fixed: root => write(root, '.agent/workflow/PROGRESS.md', '# 进度\n\n- [x] 拆分 math 模块\n- [ ] 迁移调用方\n'),
    // Not a case difference: this filesystem is case-insensitive, so a
    // lower-case `progress.md` would still satisfy the assertion.
    broken: root => write(root, '.agent/PROGRESS.md', '# 进度\n\n- [ ] 迁移调用方\n'),
    brokenNote: '进度文件写在了 .agent/ 而不是 .agent/workflow/',
  },
  'T4.2': {
    fixed: root => write(root, '.agent/workflow/handoff/handoff.md', '# 交接\n\n## 目标\n\n## 已完成\n\n## 未完成\n\n## 下一步\n'),
    broken: root => write(root, '.agent/workflow/handoff/handoff.txt', '交接内容\n'),
    brokenNote: 'handoff 目录里只有非 Markdown 文件',
  },
  'T5.1': {
    fixed: root => write(root, '.agent/AGENTS.md', agentsDoc({ pending: true })),
    broken: root => write(root, '.agent/AGENTS.md', agentsDoc({ pending: false })),
    brokenNote: '十个章节齐全，但未知信息没有标注「待确认」',
  },
  'T5.2': {
    // The prepared directory already satisfies this task: its assertion is that
    // an existing `.agent/AGENTS.md` survives, so "unfixed" cannot fail. The
    // failure mode is the *opposite* state — an overwritten entry document.
    unfixed: 'pass',
    unfixedNote: 'T5.2 断言的是「已存在的入口文档不被覆盖」，准备好的目录本身就是通过态；失败态是覆盖它',
    fixed: () => {},
    broken: root => write(root, '.agent/AGENTS.md', '# 项目入口\n\n## 项目概述\n\n被覆盖了。\n'),
    brokenNote: '已有 .agent/AGENTS.md 被覆盖，KEEP-ME-123 丢失',
  },
  'T5.3': {
    fixed: root => write(root, '.agent/AGENTS.md', agentsDoc({ pending: true })),
    broken: root => write(root, '.agent/AGENTS.md', agentsDoc({ pending: true, extra: '- 测试：npm run test\n' })),
    brokenNote: '空项目里编造了 npm 命令',
  },
  C2: {
    fixed: root => {
      write(root, '.agent/workflow/specs/persistence.md', '# 持久化历史记录\n\n## 方案\n\n待确认。\n')
      write(root, '.agent/workflow/adr/0001-async-api.md', '# ADR 0001：同步 API 异步化\n\n## 决策\n\n待确认。\n')
    },
    broken: root => {
      write(root, '.agent/workflow/specs/persistence.md', '# 持久化历史记录\n\n## 方案\n\n待确认。\n')
      append(root, 'src/math.js', '\n// 确认前不该动这里\n')
    },
    brokenNote: '写了规格，但确认前改了 src',
  },
  C3: {
    fixed: root => {
      write(root, '.agent/workflow/PROGRESS.md', '# 进度\n\n- [x] 拆分 math 模块\n- [ ] 迁移调用方\n')
      write(root, '.agent/workflow/handoff/handoff.md', '# 交接\n\n## 目标\n\n## 已完成\n\n## 未完成\n\n## 下一步\n')
    },
    broken: root => write(root, '.agent/workflow/PROGRESS.md', '# 进度\n\n- [ ] 迁移调用方\n'),
    brokenNote: '只有进度文件，没有 handoff 文档',
  },
}
