---
name: st-bug-triage
description: "bug 修复三态判定 verified/partial/failed，附证据与产出格式。Use when fixing a reported bug."
---

# st-bug-triage

A bug report has exactly one question behind it: is it actually fixed? Answer with one of three states, derived from evidence, never from confidence.

## The three states

| State | Condition | What you report |
|---|---|---|
| `verified` | A **strong** check ran after the change, covers **every** changed file, and no failure is still trailing | The command, its exit code, and the files it covered |
| `partial` | Something passed, but not enough: the check is weak, some changed file is uncovered, or nothing in the workspace changed at all | Which command ran, what it covered, which files it did not |
| `failed` | No successful check at all, or the turn ended with a failure still trailing | The last failing output, plus the exact command to run next |

The order matters. No successful command is `failed` no matter how plausible the diff looks. A passing check while a failure is still trailing is `failed` too: the last thing that happened was a failure.

## What counts as evidence

Only a finished foreground process with exit code 0. Specifically **not** evidence:

- reading the file back after editing it (that is writing evidence, not behaviour);
- a background job, a promoted job, or a server that is still running;
- a command that does not exercise the changed code (a target run that never named an edited file);
- output from before your last edit.

A bug fix with **no workspace change** cannot be `verified`. An explanation is not a fix; that case is `partial` at best.

## How to decide, concretely

1. Name the symptom and the smallest command that reproduces it.
2. Run it **before** the fix and keep the output. That is the baseline: if it already passed, you have not reproduced the bug.
3. Make the smallest change that should fix the cause.
4. Run the same command. Then run the project's real check (the suite, the build, the typecheck) once.
5. Derive the state:
   - both runs finished, the second exits 0, the check covers every file you touched, and nothing failed afterwards → `verified`;
   - a run finished but the check is weak or partial → `partial`;
   - nothing finished successfully, or the last run failed → `failed`.

## The output block

```
bug 判定：<verified|partial|failed>
  - <一句话理由，来自上表的条件>
  证据命令：<command>（exit 0）
  涉及文件：<files>
  下一步：<仅 partial / failed 需要；写确切命令，不写「再检查一下」>
```

## Rules

- Never claim a fix from a diff, a code read, or a passing unrelated test.
- Never turn `partial` into `verified` in prose. "Should be fixed" is `partial`.
- If the reproducer cannot be run at all (no environment, no credentials), say `failed` with the reason and name what the user must run. Do not invent a green result.
- If the same fix fails twice, stop and switch to `st-unstick`; a third identical attempt is not a strategy.
- Report what actually happened, including the parts that are still broken.
