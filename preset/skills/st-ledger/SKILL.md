---
name: st-ledger
description: "长跑决策日志，每步前读回。Use when a long task needs durable decisions."
---

# st-ledger

A long run forgets its own reasons. A short written ledger keeps the goal in view and lets a reviewer trust the result.

## Steps

1. Create one TSV file per task at `.agent/workflow/ledger-<task-slug>.tsv` (one task, one file — never reuse or overwrite another task's ledger), with the header `ts	phase	decision	why	evidence	result`. Put the goal and done condition in the first row. Keeping the file under `.agent/` also tells the turn guard that it is a work record, not a code change that owes a verification run.
2. Before each step, re-read the goal row and the last ten rows. Check that the next step still serves the goal. If it does not, log the drift and correct course.
3. After each real decision, append one row:
   - ts: ISO 8601 time.
   - phase: the phase or workstream.
   - decision: what you chose or did, one line.
   - why: the reason in plain words.
   - evidence: a pointer, never prose. A commit hash, `file:line`, a command and its result, or an artifact path.
   - result: the outcome, such as "tests pass", "reverted", "open".
4. Keep each cell on one line with no tabs.
5. Log reverts and dropped work too, with the reason. Failures are the most useful rows.
6. At the end, add a summary row and point the user to the file. Commit it only if a reviewer needs it.

## Stop when

- The run ends and the summary row is written.
- If three rows in a row show no progress toward the goal, stop the run and report.

## Rules

- Every row needs evidence you can open or rerun. "Looked fine" is not evidence.
- Write rows the way you would tell a teammate, plain and concrete.
- Do not rewrite old rows. Append corrections.
