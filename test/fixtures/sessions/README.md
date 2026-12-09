# 金标准会话日志 fixture

这些文件是**真实 DSH 会话日志的裁剪快照**，用来在 `npm test` 里无模型、无宿主地回归守卫决策（`test/golden.test.mjs`）。

原始日志不在本仓库里（生成机器上位于 `D:/CodeFile/Agents/.tmp/*.jsonl`，随时可能被删），所以这里存的是快照；重新裁剪需要原始日志，**`npm test` 不需要**。

## 裁剪规则

由 `scripts/golden-trim.mjs` 实现，规则与脚本注释一致：

1. **事件类型**：只保留守卫会读的 8 种 —— `turn/start`、`turn/end`、`user/message`、`tool/call`、`tool/result`、`workspace/changes`、`step/start`、`step/end`。其余一律丢弃并计数：`assistant/message`、`request/*`、`compaction/*`、`job/*`、`approval/*`、`tool/ptc-dispatch*`、`model/selection`、`session/*` 等。
2. **字段**：只保留守卫会读的字段。
   - `tool/call.arguments` **完整保留**（守卫要按被改文件的 basename 判断「目标运行」是否算证据）。
   - `tool/result` 的**文本块完整保留**（官方 shell 没有结构化退出码时，守卫靠 `[exit code: N]` 兜底）。非文本块（图片等）丢弃，`contentText` 本来也只读文本。
   - `user/message.content` 丢弃：只有 `source.kind` 决定这一轮是不是人类开的。
   - `tool/result.meta` / `message.meta` 只投影守卫读的 OPS 与进程事实（`opsOutcome`、`opsShell`、`presentationMeta.opsOutcome`、`exitCode`/`signal` 及 `shell`/`bash`/`pwsh`/`process` 的 `exitCode`）。
   - `time`、`sourceEventSeqs`、`message.id` 等不读的字段丢弃。
3. **轮次**：`--turns` 只保留部分轮次，让单文件保持在 300 KB 以内，**而不是截断任何守卫会读的文本**。归属计算在流式读取时对**整份原始日志**进行（被丢弃的事件如果声明了 `turn`，同样会推动归属游标）；写出后脚本回读自己的输出，若重新归属会把任何事件挪到别的轮次就直接失败。
4. **敏感信息**：每个保留事件都过一遍 `SENSITIVE_PATTERNS`（`scripts/golden-lib.mjs`），顺序如下。
   - **凭证形状**（`sk-…`、`Bearer …`、私钥块、`api_key`/`token`/`password`/`authorization` 的**赋值形状**）与**用户主目录**（`X:\Users\<名>`、`/home/<名>`）就地脱敏成 `«redacted:<id>»`。
   - **机器专属绝对前缀**：会话自己的 `cwd` 自动加入，`--redact-prefix` 再补（工作区根、项目根）。
   - **盘符兜底**：任何残留的 `X:\首段` 都被替换，所以 fixture 里**不存在任何真实绝对路径**——只有占位符加剩余相对结构（basename 全部保留，守卫按 basename 判定不受影响）。
   - **机器字面量**：`os.userInfo().username` **与主目录名**（Windows 上主目录常以数字账号 id 命名，如 `C:\Users\27483`，它和用户名是两个不同的字符串）。清单里只记 **sha1 摘要**，不记字面量。
   - **软命中**（裸关键字 `token` / `api_key` / `password` / `authorization` / `sk-`，以及**环境变量名**如 `apiKeyEnv` / `MAGPIE_GATEWAY_KEY`）只计数不改动：它们是正文里的普通词或变量名，不是凭证值。计数钉在 `MANIFEST.json`，`softNote` 写明已复核。
   - 写出后脚本自己再扫一遍，仍有硬命中 / 机器字面量 / 用户主目录 / 盘符路径就**拒绝完成**。

   > **两个必须记住的坑**（第一版都踩过）：
   > 1. fixture 每行是 JSON，真实路径分隔符是**转义**的：文本块里是 `\\`，`tool/call.arguments` 里是 `\\\\`。只允许一个分隔符的正则会漏掉**所有**反斜杠路径，只抓到正斜杠形式。
   > 2. 「盘符前不能是单词字符」（用来排除 `https://`、`res://`）会连带排除 `]\nD:\CodeFile\...`——原始行里 `\n` 转义留下的字面 `n` 正好在盘符前面。因此起始断言同时接受「前面是 JSON 转义」与「前面是非单词字符」。
5. **派生视图**（`--ptc-view`）：把每条 `tool/ptc-dispatch` 改写成它代表的一对 `tool/call` + `tool/result`（`turn`/`step` 取自根调用），并丢掉根层 `run_code` 事件。**守卫在生产里不读这些事件**——这个视图只用来量化盲区，不代表守卫覆盖了 PTC。

## 文件

| 文件 | 来源 | 视图 | 说明 |
|---|---|---|---|
| `one-session.jsonl` | `one-session.jsonl`（全部轮次） | 根层 | 真实 Workflow 子代理会话（验收 C4，只读任务）：官方 `read` + OPS 工具，`tool/result` 带 `meta.opsOutcome` |
| `std-0.jsonl` | `std-0.jsonl` 第 5/6/10 轮 | 根层 | 真实 ptc 预设会话：根层 `tool/call` **全部**是 `run_code`，守卫在根路径上看不到任何改动或验证事实 |
| `std-0-ptc-view.jsonl` | 同上 | **派生** | 同一批轮次的 PTC 子调用视图：守卫若读 PTC 会判出 `evidence`（改动后无成功验证） |

`MANIFEST.json` 记录每个 fixture 的来源、轮次、保留/丢弃事件计数、体积、脱敏计数（字面量与前缀都只记摘要）与扫描结果；`test/golden.test.mjs` 会校验它与磁盘一致，并要求：每个文件 < 300 KB、无硬敏感模式、无本机用户名与主目录名、无 `X:\Users\...`、**无任何盘符绝对路径**、无本机工作区前缀、软命中计数与清单一致。

## 已知覆盖边界

- **`observed` 关闭**：真实日志的 `workspace/changes` 只有 `{ turn }`，摘要要活宿主服务才有。回放因此只覆盖**工具事实路径**（`observedMutations: []`）；宿主观测路径由 `test/guard-extended.test.mjs` 用合成摘要覆盖。
- **本语料没有覆盖到的规则**：这几份真实日志里没有任何一轮出现尾部连续失败，也没有出现被守卫认作强证据的成功验证命令，所以基线里没有 `unstick` / `escalate` 规则命中，也没有 `verifications` 非空的轮次。这些规则由单元测试覆盖；金标准基线的价值在于**真实事件形状**下的回归。
- **PTC 盲区**：`std-0` 的根层视图三轮全是 `allow`（零改动事实），同一批轮次的 PTC 视图三轮全是 `evidence`。这就是「未覆盖写入者」的量化结果，报告脚本会把它单独列出来。

## 更新基线

决策基线是 `test/fixtures/golden-decisions.json`，**只能**由下面的命令显式重写：

```bash
node scripts/golden-update.mjs
```

`npm test` 只读不写；决策变化时它会 FAIL，并打印是哪个日志、哪个轮次、期望与实际分别是什么。
