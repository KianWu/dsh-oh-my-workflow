# Workflow 预设验收任务集

34 个任务，12 个 AUTO（有文件级断言）、22 个 MANUAL（需要人工看会话记录）。`run.mjs` 为每个任务准备独立的 `runs/<任务ID>` 目录，打印提示词和观察点；任务完成后可运行文件级断言。

## 边界：这个台子不会自己跑模型

**本验收台没有模型自动执行能力。** 它只做三件事：准备一个干净的小项目、把提示词原文打印出来、在任务结束后检查留下的文件。模型任务必须在**真实的 DSH 会话**里跑：

1. 新建会话，工作目录设为准备好的 `runs/<id>`；
2. 选择 **Workflow** 预设；
3. 发送 `TASK.md` 里的提示词；
4. 完成后运行 `--check`（AUTO）或人工填写 `RESULT.md`（MANUAL）。

因此「达成率」是**人工执行 + 自动评分**的结果，不是 CI 里能自己跑出来的数字。可自动回归的部分在别处：守卫决策用 `test/golden.test.mjs`（真实会话日志回放），评分器本身用 `test/acceptance-graders.test.mjs`（每个 AUTO 任务三态自检）。

## 快速开始

```bash
cd oh-my-workflow
node scripts/acceptance/run.mjs list
node scripts/acceptance/run.mjs T1.1
```

然后按输出：

```bash
node scripts/acceptance/run.mjs T1.1 --check
# 若结果目录被改名或移动过，可显式指定：
node scripts/acceptance/run.mjs T2.1 --check --dir runs/T1.1

# 复用同一个工作区时，可直接把任务文件生成到该目录（会先清空该目录）：
node scripts/acceptance/run.mjs T6.1 --dir runs/T1.1
```

`--dir` 相对 `scripts/acceptance/` 解析（不是当前目录）。

## 任务类型

- `AUTO`：有文件级断言（路由的最终产物必须体现在文件里）。12 个：`T1.1` `T1.2` `T2.1` `T3.1` `T3.2` `T4.1` `T4.2` `T5.1` `T5.2` `T5.3` `C2` `C3`。
- `MANUAL`：守卫 steer、工具面、技能命中、交付授权、生命周期等需要看会话记录，按 `TASK.md` 的观察点人工判定，并填写 `runs/<id>/RESULT.md`。**这些任务必须在 DSH 会话里由人工执行并观察**，没有别的入口。

## 评分器自检

`test/acceptance-graders.test.mjs`（已进 `npm test`）对每个 AUTO 任务断言三态：

| 状态 | 含义 | 期望 |
|---|---|---|
| 未修复 | 准备好的目录原样 | FAIL |
| 部分修复 | `samples.mjs` 里一个「看起来修好了但仍违反某条断言」的状态 | FAIL |
| 已修复 | `samples.mjs` 里按任务写的最小解 | PASS |

`T5.2` 是唯一例外：它断言的是「已存在的 `.agent/AGENTS.md` 不被覆盖」，准备好的目录本身就是通过态，所以它的失败态是**覆盖掉入口文档**（`samples.mjs` 里写明 `unfixed: 'pass'`）。

自检的存在是为了让 PASS 有意义：一个在未修复项目上也能通过的评分器，等于没有评分器。

## 清理

```bash
node scripts/acceptance/run.mjs --reset
```

`runs/` 不进仓库（`.gitignore`），汇总看 `node scripts/acceptance-report.mjs`。

## 说明

- 每个任务都从 `base/` 复制一份干净的小项目，任务之间不会互相污染。
- `T5.3` 使用空目录，用于验证「未知事实不编造」。
- `T6.3` / `T6.5` 会创建故意失败的测试，避免污染其他任务。
- `T7.3` 的提示词里是占位符 `{{OMW_ACCEPTANCE_PDF}}`：准备任务时用环境变量 `OMW_ACCEPTANCE_PDF` 替换（`OMW_ACCEPTANCE_PDF=D:/some/file.pdf node scripts/acceptance/run.mjs T7.3`）；未设置时提示词会要求模型先要一个本地 PDF 的绝对路径。任务集里不写任何机器专属路径，`test/acceptance-graders.test.mjs` 会断言这一点。
- 单元测试 `npm test` 覆盖纯函数、静态组合与评分器自检；这里覆盖真实会话行为，两者都要看。
- 历史验收记录见 [HISTORY.md](HISTORY.md)（一次性验收台时期的记录，2026-11-18）。
