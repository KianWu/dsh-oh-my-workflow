---
name: st-verify-loop
description: "改—跑真检查—读报错—修根因—再跑，直到连续通过。Use when changes need verification until green."
---

# st-verify-loop

Prove a change works by running the real check and fixing what it reports, not what you expect it to report.

## Steps

1. Pick the check before you edit: the narrowest real command that proves the change, such as one test file, a typecheck, a build, or a foreground request against a server you started in the background. Write the command down. The check must finish and exit on its own: a long-running process is not a check.
2. Run it once before the edit if you can, so you know the baseline (already failing, already passing, or broken for another reason).
3. Make the smallest edit that should satisfy the check.
4. Run the exact command. Read the full error output, including the first error, the file and line, and the stack frame in your code. Do not skim to the last line.
5. State the root cause in one sentence, based on the output. If you cannot, add one print or log line, or read the failing code, and rerun. Do not guess.
6. Fix the cause, not the symptom. Do not add a special case for the one input that the test uses.
7. Rerun the same command. Count this as one iteration.
8. When the narrow check passes, run the wider one once (the full test suite, the build, or a lint) to catch breakage elsewhere.
9. Paste the final passing output (the command and its last lines) in your reply or in the task's PROGRESS file (see st-context-reset).

## Convergence: when the loop may stop

"Green once" is not convergence. The loop stops as **done** only when all of these hold:

1. the same real check has passed **twice in a row** with no failure in between (one pass proves the last fix; two prove the fix is stable);
2. nothing is still trailing: the last command you ran finished with exit code 0;
3. the wider check has been run once since the last edit.

Anything else ends the loop as **hand back to the user**, not as done:

| Situation | What to do |
|---|---|
| One pass so far, no failure after it | Run the same command once more; do not start new edits to "polish" |
| The last two failures are the same command with the same error | Stop now. Switch to `st-unstick` and check the shared premise; a third identical attempt cannot help |
| 5 iterations without passing | Stop editing. Paste the last error and switch to `st-unstick` |
| The check cannot be run at all | Say so, name what the user must run, and do not claim success |

State the verdict in one line when you finish: `收敛：连续 N 次真实检查通过` or `未收敛：<原因>`.

## Rules

- Never weaken, skip, delete or loosen a test, assertion, type or lint rule to make the check pass. If the test is wrong, say why and ask first.
- Only a finished foreground command with exit code 0 is evidence. A background job, a promoted job or a server that is still running is not; prove a server with a foreground request, and list that request under `probes` in `.agent/workflow/verify.json` so the turn guard counts it.
- Evidence from before your last edit is stale: re-run the check after the final change.
- Never mock away the thing under test.
- Run the real command every time. Do not reason about what it would print.
- Change one thing per iteration so that you know what fixed it.
- If no check exists, write the smallest one that fails without your change, then use the loop.
