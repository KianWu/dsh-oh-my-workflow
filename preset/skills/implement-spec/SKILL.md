---
name: implement-spec
description: "实现 /to-spec 与 /to-tickets 的产物。Use when implementing published specs and tickets."
disable-model-invocation: true
---

You have been provided a spec. This spec should have tickets associated with it, describing how to implement the spec.

如果项目已配置 issue tracker，按项目约定使用它；如果没有，使用本地 markdown tracker：把内容写入 `.agent/workflow/`（specs、tickets、plans 三个目录按需创建），并在 `.agent/AGENTS.md` 的「文档与过程记录位置」中说明。

The goal is the entire spec implemented on a single **integration branch**, with every ticket resolved the way the issue tracker closes work.

The tickets are not a list of steps. They are a **task graph** with blocking relationships between them. This means there is always a **frontier** of tickets which are ready to be grabbed.

Start every subagent with a fresh context window.

Communication to and from subagents should be sparse. Communicate primarily through **context pointers**: to the spec, tickets, research notes, and previous commits. Don't duplicate information already available via pointers.

**Implementer subagents** should be run in the background where possible for maximum concurrency.

## Steps

1. Read the spec and tickets to understand the task graph.

1b. Run one freshness check with `st-spec-freshness` before the first edit: search the project's specs, tickets and ADRs for the identifiers the tickets name, and record the verdict (`clear` / `overlap` / `conflict` / `empty`). A `conflict` means a superseded or rejected decision contradicts this work — stop and ask the user before implementing past it. Report the verdict with file-and-line citations; "no conflicts" without a citation is not a check.

2. (optional) Use an **exploration subagent** to conduct any exploration required by the tickets - relevant codebase files or external documentation. Ensure the exploration subagent can save files - it should save its markdown notes in a directory outside the repo, accessible by all future subagents. This lets **implementer subagents** focus on implementation rather than exploration.

3. Create the integration branch. If the issue tracker closes work through PRs, or the user asks for one, open a draft PR after the first merge in step 5 (a branch with no commits ahead of main can't open one), marked as closing the spec and tickets.

4. Use a fresh **implementer subagent** for each ticket, each in its own worktree on its own branch. Each implementer subagent:
   - confirms its worktree is based on the integration branch before starting, and resets onto it if not;
   - 先写/更新能证明该工单的测试或最小复现，再做最小实现；没有测试框架时直接实现并用真实命令验证；
   - merges the integration branch tip into its own branch before reporting done

5. Once an **implementer subagent** completes, merge its work to the integration branch with a **merger subagent**.

6. If this changes the **frontier** of available tickets, kick off more **implementer subagents** to work on the new tickets. This allows for maximum concurrency.

7. Once all tickets are complete, call the Skill tool with `code-review` on the integration branch. Fix all issues raised by the code review in a single fresh **implementer subagent**.

8. If a draft PR exists, mark it ready for review. Otherwise, resolve each ticket the way the issue tracker closes work, and report the integration branch.

9. Clean up all **implementer subagent** worktrees.
