---
name: implement
description: "按规格或工单实现并验证。Use when a spec or tickets are ready to build."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets.

If the user passes a ticket reference, fetch it from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

## Before the first edit: one freshness check

Load `st-spec-freshness` and run its single search over the project's specs, tickets and ADRs, using the identifiers the request actually names. Then state the verdict in one line:

- `conflict` → **stop** and ask the user. A superseded or rejected decision outranks a newer ticket, and implementing past it is the expensive mistake this check exists for.
- `overlap` → continue, and name the document you are treating as the source of truth.
- `clear` → continue, and write the "no conflict" statement with the document count.
- `empty` → continue, but say "no documents to check against", never "no conflicts".

Put the verdict block in the reply (and in the ticket or `PROGRESS-*.md` when the task is long). A verdict without a file and line citation is not a verdict.

## Then implement

在预先约定的接缝处先写一条能因正确原因失败的测试（如果项目有测试框架）；没有测试框架时直接做最小实现，并用真实命令验证。不要为了形式新建测试框架。

Run typechecking regularly, single test files regularly, and the full test suite once at the end. Stop only when `st-verify-loop`'s convergence rule holds: two consecutive passes of the same real check, nothing trailing.

Once done, call the Skill tool with "code-review" to review the work.

Commit your work to the current branch.
