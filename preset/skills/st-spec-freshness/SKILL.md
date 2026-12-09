---
name: st-spec-freshness
description: "实现前检索既有规格/工单/ADR，产出冲突清单或无冲突声明。Use before implementing a spec or ticket."
---

# st-spec-freshness

Before implementing, spend one search proving the work is not already decided, already done, or already reversed. The output is a written verdict, not a feeling.

## The check

One pass, no web search, no second round of "let me also grep the tests":

1. Collect the identifiers the request actually names: paths (`preset/guard/state.mjs`), file names (`verify.json`), and identifiers (`guardState`, `st-verify-loop`). Plain prose words do not count — they match everything and prove nothing.
2. Search these roots, in this order, and only these:
   - `.agent/workflow/specs/`
   - `.agent/workflow/tickets/`
   - `.agent/workflow/decisions/` (ADRs)
   - `.agent/workflow/plans/`
   - `docs/specs/`
   - `docs/adr/`
3. For each hit, record the file, the 1-based line and the matched identifier.

## The verdict, and what each one obliges

| Verdict | Condition | What you must do |
|---|---|---|
| `conflict` | A hit document has `status: superseded`, `rejected`, `deprecated`, `abandoned` or `withdrawn` | **Stop.** Tell the user which document says the opposite and ask whether to update that document or to implement anyway. Do not decide silently. |
| `overlap` | Hits exist but no stale status; or a document is marked `done` / `closed` / `merged` | Continue, but treat the existing document as the source of truth and say which one you are following. |
| `clear` | Documents exist and no identifier matches | Continue. Write the "no conflict" statement with the count of documents searched. |
| `empty` | No spec/ticket/ADR directory at all | Continue, but say **"no documents to check against"** — never "no conflicts". The difference is the whole point of this skill. |

## The output

Put this block in the reply (and in the ticket or `PROGRESS-*.md` when the task is long):

```
规格保鲜：<verdict>
  冲突：<file>:<line> 命中「<identifier>」—— <一句话说明它要求什么>
  重叠：<file>:<line> 命中「<identifier>」
  无冲突声明：扫过 <N> 个文档（<M> 个目录），请求里的 <K> 个标识符无一命中。
```

Every line that names a document carries a line number. A verdict without a citation is not a verdict.

## Rules

- One search. If it is inconclusive, say it is inconclusive and name what is missing — do not keep widening the net until something appears.
- A stale ADR outranks a fresh ticket: the decision was reversed after the ticket was written.
- Finding nothing is a result. Report it with the counts so the user can see the search actually happened.
- Never edit a spec or ADR to make the check pass. That is a user decision, not a cleanup.
- This check runs **before** the first edit. Running it after implementation and calling it a review is not the same thing.
