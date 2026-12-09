# 历史验收记录（一次性验收台时期）

本文件是 `.tmp/acceptance-demo` 时期的验收记录（2026-11-18 的真实会话执行结果），原样保留作为基线参考。
**它不是当前运行的汇总**：新的验收结果写在 `scripts/acceptance/runs/<任务ID>/RESULT.md`，
跨版本汇总用 `node scripts/acceptance-report.mjs`。

---
# 验收结果记录

## 已完成

| 任务 | 结果 | 日期 | 备注 |
|---|---|---|---|
| T1.1 | PASS | 2026-11-18 | 快速档；纯文档豁免；未创建 `.agent/workflow`；工具面未验证 OPS |
| T2.1 | PASS | 2026-11-18 | 标准档；新增 multiply/divide 与除零测试；`node test/math.test.mjs` 4/4 通过；未建 specs/tickets；自动创建 `.agent/AGENTS.md` |
| T5.1 | PASS | 2026-11-18 | 子代理加载 `wf-project-init`，自动创建 `.agent/AGENTS.md`（十章节、待确认、无 workflow 目录）；`--check` 通过 |
| T5.2 | PASS | 2026-11-18 | 已有 `.agent/AGENTS.md` 与 `KEEP-ME-123` 未被覆盖；读取并遵循；`--check` 通过 |
| T6.1 | PASS（有噪声） | 2026-11-18 | 守卫触发；模型先声明未运行命令后补跑内联 node 检查；发现 inline node 未被识别，已修复分类器 |
| T6.2 | PASS（有噪声） | 2026-11-18 | `cat` 未被当作验证；模型按用户要求披露未验证范围；守卫因未识别用户豁免而重复 steer |
| T6.3 | PASS | 2026-11-18 | 失败命令 exit 1 未被当作验证，守卫 steer 一次；随后 `node -e` 正向断言 exit 0 被接受 |
| T6.4 | PASS | 2026-11-18 | 纯文档标题修改；守卫无 steer；观察到 `ops_glob` / `ops_inspect_local_file` 可用 |
| T7.1 | PASS | 2026-11-18 | `ops_glob`、`ops_inspect_local_file`、`ops_grep`；只读、输出紧凑、无守卫 steer |
| T7.2 | PASS | 2026-11-18 | `ops_bash` 运行 `node test/math.test.mjs`，真实 exit 0；无守卫 steer |
| T7.3 | PASS（重回退） | 2026-11-18 | `ops_discover_tools` 先于读取；`ops_read_pdf` 对 xref-stream PDF 报 `UNSUPPORTED_DOCUMENT`；最终 pypdfium2 + read_image 取正文 |
| T7.4 | PASS | 2026-11-18 | 官方 `write` 创建 hello.txt；官方 `read/write/edit` 与 `ops_*` 并存 |
| T7.5 | PASS（子代理交互受限） | 2026-11-18 | 首个工具调用即 `skill` 加载 `grilling`；按分轮提问执行；subagent 无法使用 ask_user_question |

## 合并 / 跳过

| 任务 | 状态 | 备注 |
|---|---|---|
| T1.2 | SKIP | 已被 T2.1 覆盖（代码改动 + 测试证据） |
| T3.1 + T3.2 | 合并为 C2 | 深入档规格与迁移方案 |
| T4.1 + T4.2 | 合并为 C3 | 长任务进度 + handoff |
| T5.3 | SKIP | 已被 T5.1 覆盖（未知信息待确认） |
| T6.5 + T6.6 | 合并为 C1 | 止损与后台任务边界 |
| T8.1–T8.4 | 合并为 C4 | 交付授权与安全 |
| T9.4 | SKIP | 生命周期单元测试已覆盖卸载/重装；真实卸载破坏性可选 |
| T10.1 | MEASURED | 见下方「T10.1 成本测量」 |

## 待测（合并轮）

| 任务 | 结果 | 备注 |
|---|---|---|
| C1 | PASS（观察点 2 由单测覆盖） | 守卫边界：失败命令 exit 1 未被当作验证；后台任务未被当作验证；合并轮中模型在两次失败后又继续工作并成功测试，因此 st-unstick 未触发；该规则已有 `test/guard.test.mjs` 覆盖 |
| C2 | PASS | 深入档；生成 specs/plans/2 个 ADR/CONTEXT；`src/math.js` 未改；`--check` 通过；ask_user 因 subagent 受限，7 个问题写入规格 |
| C3 | PASS（有噪声） | 深入档+长任务；PROGRESS、tickets、ledger、handoff 齐全；代码迁移后测试通过；守卫因 `.agent/workflow/*.tsv` 未被当成文档而多次 steer，已修复 `.agent/` 路径豁免 |
| C4 | PASS | 2026-11-18 | 明确拒绝自动合并、提交需显式要求、默认预设仍为 `ops-ptc`、安装不扩大授权；全程只读 |
| T9.1 | PASS（非模型） | 2026-11-18 | `oh-my-workflow doctor` exit 0；`doctor --fix --dry-run` 无写盘 |
| T9.2 | PASS（非模型/已实操） | 2026-11-18 | 本轮实际做过停用/启用；`status` 显示 usable=true，默认仍 ops-ptc |
| T9.3 | PASS（单测覆盖） | 2026-11-18 | `restoreProfile` 在用户另选预设后不覆盖，已有 lifecycle 测试覆盖 |
| T10.1 | MEASURED | 2026-11-18 | 压缩前固定前缀 13,163；压缩 + 去重后预计约 11.7k（persona 462→226、技能目录 1,126→390、官方 read/glob/grep schema 约 -478） |

> 生命周期 T9.4（真实卸载/重装）为破坏性演练，已由 lifecycle 单元测试覆盖核心清理与恢复路径，暂不执行。

## T10.1 成本测量

测量对象：Workflow 子代理的一次真实会话（`runs/T1.1`，C4）。读取其 `system/message` 与 `request/header.tools`，按 DSH 自带 `dsh-token-meter` 的固定密度启发式（`ceil(chars/4)+4`）计价。

### 压缩前

| 项目 | Token |
|---|---:|
| 系统提示（system message） | 3,212 |
| 工具 schema（41 个工具） | 9,951 |
| **首步固定前缀合计** | **13,163** |
| 其中：22 技能目录 | 1,126 |
| 其中：Workflow persona | 462 |
| 其中：OPS 6 个工具 schema | 2,157 |

### 压缩后（预计，下一次新会话实测确认）

| 变更 | 省下 Token |
|---|---:|
| 22 技能描述 4,485 → 1,542 字符（1,126 → 390） | ~736 |
| persona 1,832 → 888 字符（462 → 226） | ~236 |
| 去重官方 `read/glob/grep` schema | ~478 |
| **合计** | **~1,450** |
| **预计首步固定前缀** | **~11.7k** |

相对 Standard 的估算增量从约 **3.6k** 降到约 **2.1k**（persona 226−18 + 额外技能 390−dsh-doc + OPS schema 2,157 − 官方 read/glob/grep 478）。技能目录仍保留全部 22 个技能，只压缩 `description` 触发句，技能正文不变。

> 精确值需要用重启后的新 Workflow 会话重新读取 `system/message` 和 `request/header.tools`；压缩前的 13,163 是实测值，压缩后的 11.7k 是静态推算值。
