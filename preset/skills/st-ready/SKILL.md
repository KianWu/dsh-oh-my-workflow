---
name: st-ready
description: "把工作做到可交付状态并停在合并之前：复验、复核、给出结论。Use when preparing work for a human to merge or accept."
---

# st-ready

Do everything a reviewer needs before they merge, and stop before the merge.

Delivery authority: committing, pushing and opening a PR need the user's explicit request. If they have not asked, stop at a clean working tree and report — do not create a branch, a commit or a PR on your own initiative.

## Steps

1. Re-read the acceptance check for this task (from the plan, the ticket or the PROGRESS file) and confirm it still describes the current goal. If it does not, fix the check before anything else.
2. Re-prove the change with fresh evidence: run the narrowest real command that proves it, then the wider one (full test suite, build, lint). Paste the command and its result. Evidence produced before the last edit does not count.
3. Review the diff as a reviewer who did not write it: scope matches the request, no debug output or temporary files, no unrelated refactors, public API or behaviour changes documented. Use `code-review` or an independent subagent when the change is large.
4. Check the delivery state: the working tree contains only the intended change, no stray files, long-lived docs updated. If the user did ask for a commit or a PR, use the repository's own tooling — git, or a forge tool when the host provides one — and report the branch, the head SHA and the check status.
5. Report exactly one verdict:
   - **Ready**: the acceptance check passes with fresh evidence and the review is clean.
   - **Waiting on approval**: only a human decision or approval is missing. Name it.
   - **Blocked**: say what stops it, what you tried and what you need.
6. List the remaining risks and everything you could not verify.

## Stop when

- One of the three verdicts is written and its evidence is in the report.
- Six fix-and-recheck rounds pass without a green acceptance check. Report Blocked.

## Rules

- Never merge, never enable auto-merge, never join a merge queue, never push to the default branch.
- Do not ask another agent to do any of those.
- Do not weaken a test, an assertion, a type or a lint rule to reach Ready.
- Show the evidence for the verdict: the commands, their results and the diff scope.
