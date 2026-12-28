---
name: handoff
description: "写一份交接文档供新会话接手。Use when another agent or session will continue the work."
argument-hint: "What will the next session be used for?"
disable-model-invocation: false
---

Write a handoff document summarising the current conversation so a fresh agent can continue the work.

- In a project session, save it under `.agent/workflow/handoff/handoff-<task-slug>.md` inside the project (create the directory if missing; pick a short stable task slug and keep one current handoff per task rather than scattering files). This path is always allowed to be written even when the workflow tier ceiling is `快速` or `标准`. If there is no usable project working directory, fall back to the temporary directory of the user's OS.
- Include: goal and current boundaries, completed work with verification evidence (command + exit code), unfinished work, key decisions and failed approaches already ruled out, pointers to any specs/plans/ADRs/progress files, and the exact next step. Also include a "suggested skills" section suggesting skills the next session should invoke.
- Do not duplicate content already captured in other artifacts (specs, plans, ADRs, issues, commits, diffs). Reference them by path or URL instead.
- Redact any sensitive information, such as API keys, passwords, or personally identifiable information.
- After saving, tell the user the document path and remind them to open a new session and point it at that file to continue. Do not keep expanding this session's context after handing off.
- If the user passed arguments, treat them as a description of what the next session will focus on and tailor the doc accordingly.
