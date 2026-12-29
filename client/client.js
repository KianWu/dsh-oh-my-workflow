/**
 * dsh-oh-my-workflow — client half.
 *
 * Hand-written plain JavaScript, no build step: this file IS the artifact the
 * host serves, so every module-body side effect (including the stylesheet)
 * lives inside the factory closure and runs at materialization, never at
 * script execution.
 *
 * Surfaces, for Workflow sessions only:
 *
 *   conversation.input.left           唯一入口按钮「工作流 · <上限>」
 *   shell.overlay                     Workflow 工作台浮层（档位 / 操作 / 验收）
 *   conversation.chat.commandview     `/wf-*` 命令行（按命令名 keyed）
 *
 * Three rules the whole file obeys:
 *
 *  1. **Only Workflow sessions.** Every component reads the durable
 *     `agent-preset/selected` event (or, for a command row, the `wf-` command
 *     name itself) and renders `null` otherwise.
 *  2. **The UI is not the source of truth.** Facts are recomputed from the
 *     session's durable event window or the host snapshot route. The tier
 *     button asks via `/wf-tier <上限>`; the model picks its own per-task tier
 *     within that cap and may declare a different tier for a single task.
 *  3. **Fail open, and surface command errors.** A missing service or snapshot
 *     removes one line of UI; a failed command shows an inline alert inside
 *     the panel instead of failing silently.
 *
 * The verification / mutation reading below mirrors `preset/guard/*` (official
 * `write` / `edit` and `bash` / `pwsh` tools only). It is a mirror, not an
 * import: this file runs in the browser and only requires `react`.
 */
window.__ModuleLoader__.load({
  id: 'dsh-oh-my-workflow',
  factory: function (require) {
    var module = { exports: {} };
    var exports = module.exports;

    var React = require('react');
    var h = React.createElement;

    /* ─────────────────────────── constants ─────────────────────────── */

    var PACKAGE_ID = 'dsh-oh-my-workflow';
    var PLUGIN_NAME = 'oh-my-workflow-client';
    var WORKFLOW_PRESET = 'workflow';
    /** Document-relative form of the host's `/api/oh-my-workflow.snapshot`. */
    var SNAPSHOT_ROUTE = 'api/oh-my-workflow.snapshot';
    var SNAPSHOT_POLL_MS = 60000;
    var GUARD_SOURCE_KIND = 'workflow-turn-guard';
    var HUMAN_SOURCE_KIND = 'user';
    /** Reference label for `sessions.retain`; a plain string at runtime. */
    var REFERENCE_SOURCE = 'oh-my-workflow';
    var STYLE_ID = 'oh-my-workflow-client-css';

    var SLOTS = {
      trigger: 'conversation.input.left',
      panel: 'shell.overlay',
      commandView: 'conversation.chat.commandview',
    };

    /** Every command `preset/commands.mjs` registers, plus panel-driven ones. */
    var COMMAND_NAMES = [
      'wf-spec',
      'wf-tickets',
      'wf-implement',
      'wf-implement-spec',
      'wf-architecture',
      'wf-route',
      'wf-init',
      'wf-verify',
      'wf-review',
      'wf-handoff',
      'wf-status',
      'wf-stop',
      'wf-tier',
      'wf-board',
    ];

    var TIERS = [
      { id: 'quick', label: '快速', hint: '不做任何计划、不拷问，直接执行并验证' },
      { id: 'standard', label: '标准', hint: '简单小改直接做；未确认方案先给精炼 A/B 对比拍板，不写详细计划文档' },
      { id: 'deep', label: '深入', hint: '模型按复杂度自选；深入时走原生计划评审（右侧计划页 + 评审卡），批准后执行' },
    ];

    var TIER_ALLOWED_TEXT = {
      quick: '允许档位：仅快速',
      standard: '允许档位：快速、标准',
      deep: '允许档位：快速、标准、深入',
    };

    /**
     * Action-tab buttons in display order. `skill` is the skill loaded by the
     * slash command; pure control commands name their source instead. `hint`
     * is the beginner-facing functional summary shown in the hover tooltip.
     */
    var ACTION_ITEMS = [
      {
        label: '补验证', command: '/wf-verify', skill: 'st-verify-loop',
        hint: '针对刚改过的代码补跑真实的测试或检查命令，失败就修根因再跑。适合已经改了代码但还没验证时使用。',
      },
      {
        label: '转为工单', command: '/wf-tickets', skill: 'to-tickets',
        hint: '把当前讨论或计划拆成带依赖顺序的工单文件，放到 .agent/workflow/tickets/ 下，方便后续逐项实现。',
      },
      {
        label: '交接', command: '/wf-handoff', skill: 'handoff',
        hint: '整理一份给新会话看的交接文档（目标、已完成、未完成、验证证据、下一步），放到 .agent/workflow/handoff/。',
      },
      {
        label: '写规格', command: '/wf-spec', skill: 'to-spec',
        hint: '把当前对话里已经谈妥的需求整理成正式规格文档，写到 .agent/workflow/specs/。属于手动明确指令，不受档位上限限制。',
      },
      {
        label: '实现', command: '/wf-implement', skill: 'implement',
        hint: '按照已经确认的规格或工单开始写代码、实现功能并运行验证。适合方案已经定好、准备动手时使用。',
      },
      {
        label: '评审', command: '/wf-review', skill: 'code-review',
        hint: '从代码规范和规格符合度两个角度审查当前改动，找出潜在 bug、遗漏边界和改进点并给出修改建议。',
      },
      {
        label: '架构优化', command: '/wf-architecture', skill: 'improve-codebase-architecture',
        hint: '扫描代码里模块职责不清、耦合过深的结构问题，产出一份架构改进建议报告（只出报告，不直接大改代码）。',
      },
      {
        label: '项目初始化', command: '/wf-init', skill: 'wf-project-init',
        hint: '扫描项目真实的测试/构建命令、技术栈与目录结构，生成或补充 .agent/AGENTS.md 入口文档；已有文件不会被覆盖。',
      },
      {
        label: '守卫状态', command: '/wf-status', source: '纯守卫统计命令（不加载技能）', silent: true,
        hint: '查看本会话和工作区守卫的遥测汇总：验证决策次数、打回 steer 次数、链封顶次数等。只看统计，不会唤醒模型。',
      },
      {
        label: '重置守卫', command: '/wf-stop', source: '纯守卫控制命令（不加载技能）', silent: true,
        hint: '清零本会话守卫的打回计数与跨轮提醒链，让守卫重新开始计数。守卫本身不会被关闭，也不会取消正在跑的任务。',
      },
      {
        label: '开启任务板', command: '/wf-board on', source: '任务板开关命令（需先开启才能导入工单）', silent: true,
        hint: '为当前会话开启宿主 Team 任务模式（开启后工具面出现团队任务工具）。开启后再用下方「导入工单到任务板」把工单搬上任务板。',
      },
      {
        label: '关闭任务板', command: '/wf-board off', source: '任务板开关命令（不加载技能）', silent: true,
        hint: '关闭当前会话的 Team 任务工具开关；已经建好的任务仍保留在宿主里不会删除，工单 Markdown 文件也不受影响。',
      },
      {
        label: '导入工单到任务板', command: '/wf-board import', source: '任务板导入命令（需先用「开启任务板」）', silent: true,
        hint: '把 .agent/workflow/tickets/ 里的 Markdown 工单按依赖顺序批量建到任务板上。重复导入幂等，不会重复建任务。',
      },
    ];

    var PANEL_TABS = [
      { id: 'tier', label: '档位' },
      { id: 'action', label: '操作' },
      { id: 'accept', label: '验收' },
    ];

    /* Mirrors of `preset/guard/mutations.mjs` and `preset/guard/evidence.mjs` (official tools). */
    var MUTATION_TOOLS = ['write', 'edit'];
    var OFFICIAL_MUTATION_TOOLS = ['write', 'edit'];
    var CHECK_TOOLS = ['bash', 'pwsh'];
    var DOCUMENTATION_SUFFIXES = ['.md', '.mdx', '.txt', '.rst', '.adoc'];

    /* ─────────────────────────── small helpers ─────────────────────────── */

    function isRecord(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function messageOf(error) {
      return String((error && error.message) || error);
    }

    function integer(value) {
      return typeof value === 'number' && isFinite(value) && Math.floor(value) === value ? value : undefined;
    }

    function clip(text, limit) {
      var value = typeof text === 'string' ? text : '';
      return value.length > limit ? value.slice(0, limit) + '…' : value;
    }

    function joinText(content) {
      if (typeof content === 'string') return content;
      if (!Array.isArray(content)) return '';
      var parts = [];
      for (var i = 0; i < content.length; i += 1) {
        var block = content[i];
        if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      }
      return parts.join('\n');
    }

    /* ─────────────────────── durable event reading ─────────────────────── */

    function durableEvents(entries) {
      var out = [];
      if (!Array.isArray(entries)) return out;
      for (var i = 0; i < entries.length; i += 1) {
        var entry = entries[i];
        if (entry === null || typeof entry !== 'object') continue;
        if (entry.type === 'transient') continue;
        if (entry.type === 'event' && entry.event) {
          out.push(entry.event);
          continue;
        }
        if (typeof entry.type === 'string' && entry.seq !== undefined) out.push(entry);
      }
      return out;
    }

    function unwrapEvent(entry) {
      if (entry && entry.type === 'event' && isRecord(entry.event)) return entry.event;
      return entry;
    }

    function presetOf(events) {
      if (!Array.isArray(events)) return null;
      for (var i = events.length - 1; i >= 0; i -= 1) {
        var event = unwrapEvent(events[i]);
        if (!event || event.type !== 'agent-preset/selected') continue;
        var preset = event.data && event.data.agentPreset;
        if (typeof preset === 'string' && preset !== '') return preset;
      }
      return null;
    }

    function isWorkflowSession(events) {
      return presetOf(events) === WORKFLOW_PRESET;
    }

    function isHumanTurnOpener(event) {
      return !!(event && event.type === 'user/message' && event.data
        && event.data.source && event.data.source.kind === 'user');
    }

    function attributeTurns(events) {
      var attributed = [];
      var current;
      var closed = false;
      for (var i = 0; i < events.length; i += 1) {
        var event = events[i];
        var declared = event && event.data ? event.data.turn : undefined;
        if (typeof declared === 'number') {
          current = declared;
          closed = event.type === 'turn/end';
        } else if (typeof current === 'number' && closed && isHumanTurnOpener(event)) {
          current += 1;
          closed = false;
        }
        attributed.push({ event: event, turn: current });
      }
      return attributed;
    }

    /** Latest real turn from explicit data.turn; log-only command records never invent a turn. */
    function latestTurn(events) {
      var explicit = null;
      for (var i = 0; i < events.length; i += 1) {
        var declared = events[i] && events[i].data ? events[i].data.turn : undefined;
        if (typeof declared === 'number' && (explicit === null || declared > explicit)) explicit = declared;
      }
      if (explicit !== null) return explicit;
      var attributed = attributeTurns(events);
      var latest = null;
      for (var j = 0; j < attributed.length; j += 1) {
        var turn = attributed[j].turn;
        if (typeof turn === 'number' && (latest === null || turn > latest)) latest = turn;
      }
      return latest;
    }

    function eventsOfTurn(events, turn) {
      var attributed = attributeTurns(events);
      var out = [];
      for (var i = 0; i < attributed.length; i += 1) {
        if (attributed[i].turn === turn) out.push(attributed[i].event);
      }
      return out;
    }

    function parseToolArguments(raw) {
      if (isRecord(raw)) return raw;
      if (typeof raw !== 'string' || raw.trim() === '') return {};
      try {
        var parsed = JSON.parse(raw);
        return isRecord(parsed) ? parsed : {};
      } catch (error) {
        return {};
      }
    }

    function pathsFromArguments(args) {
      if (!isRecord(args)) return [];
      var found = [];
      var push = function (value) {
        if (typeof value === 'string' && value.trim() !== '') found.push(value);
      };
      var keys = ['file_path', 'filePath', 'path', 'file', 'target', 'destination', 'source'];
      for (var i = 0; i < keys.length; i += 1) push(args[keys[i]]);
      var lists = ['paths', 'file_paths', 'files'];
      for (var j = 0; j < lists.length; j += 1) {
        var list = args[lists[j]];
        if (Array.isArray(list)) for (var k = 0; k < list.length; k += 1) push(list[k]);
      }
      if (Array.isArray(args.edits)) {
        for (var e = 0; e < args.edits.length; e += 1) {
          var edit = args.edits[e];
          if (isRecord(edit)) push(edit.path !== undefined ? edit.path : (edit.file_path !== undefined ? edit.file_path : edit.filePath));
        }
      }
      var seen = {};
      var unique = [];
      for (var n = 0; n < found.length; n += 1) {
        if (seen[found[n]] === true) continue;
        seen[found[n]] = true;
        unique.push(found[n]);
      }
      return unique;
    }

    function toolOutcomes(events) {
      var calls = {};
      var outcomes = [];
      for (var i = 0; i < events.length; i += 1) {
        var event = events[i];
        if (!event) continue;
        if (event.type === 'tool/call') {
          var callId = event.data && event.data.callId;
          if (typeof callId === 'string') {
            calls[callId] = {
              name: event.data && typeof event.data.name === 'string' ? event.data.name : 'unknown',
              arguments: event.data ? event.data.arguments : undefined,
            };
          }
          continue;
        }
        if (event.type !== 'tool/result') continue;
        var data = isRecord(event.data) ? event.data : {};
        var message = isRecord(data.message) ? data.message : {};
        var id = typeof message.toolCallId === 'string'
          ? message.toolCallId
          : (message.source && typeof message.source.callId === 'string' ? message.source.callId : undefined);
        var call = id === undefined ? undefined : calls[id];
        outcomes.push({
          callId: id,
          name: call ? call.name : 'unknown',
          args: parseToolArguments(call ? call.arguments : undefined),
          isError: message.isError === true,
          meta: isRecord(data.meta) ? data.meta : undefined,
          message: message,
          text: joinText(message.content),
          turn: data.turn,
          step: data.step,
        });
      }
      return outcomes;
    }

    /** Did this official `write` / `edit` call change files? */
    function mutationFact(outcome) {
      var name = outcome && outcome.name;
      if (MUTATION_TOOLS.indexOf(name) < 0) return null;
      var paths = pathsFromArguments(outcome.args);
      var changed = outcome.isError !== true;
      return { tool: name, changed: changed, paths: paths, reason: changed ? 'official-success' : 'tool-error' };
    }

    function onlyDocumentation(paths) {
      if (!Array.isArray(paths) || paths.length === 0) return false;
      for (var i = 0; i < paths.length; i += 1) {
        var normalized = String(paths[i]).replace(/\\/g, '/').toLowerCase();
        if (normalized === '.agent' || normalized.indexOf('.agent/') === 0 || normalized.indexOf('/.agent/') >= 0) continue;
        var matched = false;
        for (var j = 0; j < DOCUMENTATION_SUFFIXES.length; j += 1) {
          if (normalized.length >= DOCUMENTATION_SUFFIXES[j].length
            && normalized.slice(-DOCUMENTATION_SUFFIXES[j].length) === DOCUMENTATION_SUFFIXES[j]) {
            matched = true;
            break;
          }
        }
        if (!matched) return false;
      }
      return true;
    }

    function commandOf(outcome) {
      var args = outcome.args;
      if (!isRecord(args)) return undefined;
      if (typeof args.command === 'string' && args.command.trim() !== '') return args.command;
      if (typeof args.script_path === 'string' && args.script_path.trim() !== '') return args.script_path;
      return undefined;
    }

    function exitCodeFromText(text) {
      if (typeof text !== 'string') return undefined;
      var pattern = /\[exit code:\s*(-?\d+)\]/gi;
      var last;
      var match = pattern.exec(text);
      while (match !== null) {
        last = match;
        match = pattern.exec(text);
      }
      return last === undefined ? undefined : Number(last[1]);
    }

    /** Official `bash` / `pwsh` process result; `null` for non-shell tools. */
    function shellFact(outcome) {
      if (!outcome || CHECK_TOOLS.indexOf(outcome.name) < 0) return null;
      var command = commandOf(outcome);
      var meta = isRecord(outcome.meta) ? outcome.meta : {};
      var direct = [
        meta.exitCode,
        meta.shell ? meta.shell.exitCode : undefined,
        meta.bash ? meta.bash.exitCode : undefined,
        meta.pwsh ? meta.pwsh.exitCode : undefined,
        meta.process ? meta.process.exitCode : undefined,
      ];
      var code;
      for (var i = 0; i < direct.length; i += 1) {
        var candidate = integer(direct[i]);
        if (candidate !== undefined) {
          code = candidate;
          break;
        }
      }
      if (code === undefined) code = exitCodeFromText(outcome.text);
      var signal = typeof meta.signal === 'string' && meta.signal !== '' ? meta.signal : undefined;
      if (signal !== undefined) {
        return { command: command, completed: false, exitCode: code === undefined ? null : code, signal: signal, reason: 'signal' };
      }
      if (code === undefined) {
        return outcome.isError === true
          ? { command: command, completed: false, exitCode: null, reason: 'missing-exit-code' }
          : { command: command, completed: true, exitCode: 0, reason: 'assumed-ok' };
      }
      return { command: command, completed: code === 0, exitCode: code, reason: code === 0 ? 'ok' : 'non-zero-exit' };
    }

    var PROJECT_CHECK_PATTERNS = [
      /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|tests|typecheck|type-check|build|lint|check)\b/i,
      /\b(?:npm|pnpm|yarn|bun)\s+exec\s+(?:tsc|vitest|jest|eslint|playwright)\b/i,
      /\b(?:npx|pnpx)\s+(?:tsc|vitest|jest|eslint|playwright)\b/i,
      /\b(?:tsc|vitest|jest|mocha|eslint|biome|pytest|mypy|ruff)\b/i,
      /\bpython(?:3)?\s+-m\s+(?:pytest|unittest|mypy|compileall)\b/i,
      /\bcargo\s+(?:test|check|build|clippy)\b/i,
      /\bgo\s+(?:test|build|vet)\b/i,
      /\bdotnet\s+(?:test|build)\b/i,
      /\b(?:mvn|mvnw)\s+(?:test|verify|package)\b/i,
      /\b(?:gradle|gradlew)\s+(?:test|check|build)\b/i,
      /\bmake\s+(?:test|check|build)\b/i,
      /\bcmake\s+--build\b/i,
      /\bnode\s+--test\b/i,
      /\b(?:bun|deno)\s+(?:test|check|lint)\b/i,
      /\b(?:uv|poetry|pdm|pipenv)\s+run\s+(?:pytest|mypy|ruff|tox|nox)\b/i,
      /\b(?:npm|pnpm|yarn|bun)\s+run\s+[\w:-]*(?:test|check|verify|build|lint|type|spec|e2e)[\w:-]*/i,
    ];

    var TARGET_RUN_PATTERNS = [
      /\bnode\s+(?:\.\/)?([^\s]+\.(?:mjs|cjs|js))\b/i,
      /\bnode\b[^\n]*(?:\s|^)(?:-e|--eval|--input-type)\b/i,
      /\bpython(?:3)?\s+(?:\.\/)?([^\s]+\.py)\b/i,
      /\bpython(?:3)?\s+-c\b/i,
      /(?:^|\s)(?:\.\/)?([^\s]+\.(?:exe|cmd|bat|ps1|sh))\b/i,
      /\b(?:dotnet|go|gradle|gradlew|flutter|deno|bun)\s+run\b/i,
    ];

    function mentionsAny(command, files) {
      if (!Array.isArray(files) || files.length === 0) return false;
      var normalized = command.replace(/\\/g, '/').toLowerCase();
      for (var i = 0; i < files.length; i += 1) {
        var parts = String(files[i]).replace(/\\/g, '/').split('/');
        var base = parts[parts.length - 1];
        if (base !== undefined && base !== '' && normalized.indexOf(base.toLowerCase()) >= 0) return true;
      }
      return false;
    }

    function classifyCommand(command, mutatedFiles) {
      if (typeof command !== 'string' || command.trim() === '') return { strong: false, reason: 'no-command' };
      for (var i = 0; i < PROJECT_CHECK_PATTERNS.length; i += 1) {
        if (PROJECT_CHECK_PATTERNS[i].test(command)) return { strong: true, reason: 'project-check' };
      }
      for (var j = 0; j < TARGET_RUN_PATTERNS.length; j += 1) {
        if (TARGET_RUN_PATTERNS[j].test(command)) {
          return mentionsAny(command, mutatedFiles)
            ? { strong: true, reason: 'target-run' }
            : { strong: false, reason: 'target-run-without-edited-file' };
        }
      }
      return { strong: false, reason: 'not-a-strong-check' };
    }

    function steerFacts(turnEvents) {
      var steers = 0;
      var fresh = false;
      for (var i = 0; i < turnEvents.length; i += 1) {
        var event = turnEvents[i];
        if (!event || event.type !== 'user/message') continue;
        var kind = event.data && event.data.source ? event.data.source.kind : undefined;
        if (kind === GUARD_SOURCE_KIND) steers += 1;
        else if (kind === HUMAN_SOURCE_KIND) fresh = true;
      }
      return { steers: steers, freshUserTurn: fresh };
    }

    function summarizeTurn(events, turn) {
      var turnEvents = eventsOfTurn(events, turn);
      var outcomes = toolOutcomes(turnEvents);
      var mutations = [];
      var mutatedFiles = [];
      var seen = {};
      for (var i = 0; i < outcomes.length; i += 1) {
        var fact = mutationFact(outcomes[i]);
        if (fact === null || !fact.changed) continue;
        mutations.push(fact);
        for (var p = 0; p < fact.paths.length; p += 1) {
          if (seen[fact.paths[p]] === true) continue;
          seen[fact.paths[p]] = true;
          mutatedFiles.push(fact.paths[p]);
        }
      }

      var verifications = [];
      var strong = null;
      var failedShells = 0;
      for (var j = 0; j < outcomes.length; j += 1) {
        var shell = shellFact(outcomes[j]);
        if (shell === null) continue;
        if (!shell.completed) {
          failedShells += 1;
          continue;
        }
        var classification = classifyCommand(shell.command, mutatedFiles);
        var entry = {
          tool: outcomes[j].name,
          command: shell.command === undefined ? null : shell.command,
          exitCode: shell.exitCode,
          strong: classification.strong,
          reason: classification.reason,
        };
        verifications.push(entry);
        if (entry.strong) strong = entry;
      }

      var steers = steerFacts(turnEvents);
      return {
        turn: turn,
        hasEvents: turnEvents.length > 0,
        mutationCount: mutations.length,
        mutatedFiles: mutatedFiles,
        documentationOnly: onlyDocumentation(mutatedFiles),
        verified: strong,
        verifications: verifications.slice(-3),
        failedShells: failedShells,
        guardSteers: steers.steers,
        freshUserTurn: steers.freshUserTurn,
      };
    }

    function eventChain(events) {
      var steers = 0;
      for (var i = 0; i < events.length; i += 1) {
        var event = events[i];
        if (!event || event.type !== 'user/message') continue;
        var kind = event.data && event.data.source ? event.data.source.kind : undefined;
        if (kind === HUMAN_SOURCE_KIND) steers = 0;
        else if (kind === GUARD_SOURCE_KIND) steers += 1;
      }
      return { steers: steers, lastRule: null };
    }

    function assistantText(event) {
      var data = isRecord(event.data) ? event.data : {};
      if (isRecord(data.message) && data.message.content !== undefined) return joinText(data.message.content);
      if (data.content !== undefined) return joinText(data.content);
      if (typeof data.text === 'string') return data.text;
      return '';
    }

    /** `command/run` payload fields: `data.args` first, legacy `rawInput` fallback. */
    function commandFields(event) {
      var data = isRecord(event.data) ? event.data : {};
      var command = isRecord(data.command) ? data.command : {};
      var name = data.name !== undefined ? data.name : (command.name !== undefined ? command.name : data.commandName);
      var args = data.args !== undefined ? data.args : (data.rawInput !== undefined ? data.rawInput : command.rawInput);
      return {
        name: typeof name === 'string' ? name : null,
        args: typeof args === 'string' ? args : '',
      };
    }

    function normalizeTierCap(value) {
      if (typeof value !== 'string') return null;
      var text = value.replace(/^\s+|\s+$/g, '');
      if (text === 'quick' || text === '快速' || text === '快速档') return 'quick';
      if (text === 'standard' || text === '标准' || text === '标准档') return 'standard';
      if (text === 'deep' || text === '深入' || text === '深入档') return 'deep';
      return null;
    }

    /**
     * The tier CAP chosen through `/wf-tier` (`'quick' | 'standard' | 'deep'`).
     * Pairs `command/done` by `commandId`: a run whose done is not `success` is
     * ignored; a run with no done yet (just clicked) is adopted optimistically.
     */
    function tierCapOf(events, defaultCap) {
      var fallback = normalizeTierCap(defaultCap) || 'standard';
      if (!Array.isArray(events)) return fallback;
      var failedIds = {};
      var i;
      for (i = 0; i < events.length; i += 1) {
        var doneEvent = unwrapEvent(events[i]);
        if (!doneEvent || doneEvent.type !== 'command/done' || !isRecord(doneEvent.data)) continue;
        var doneId = doneEvent.data.commandId;
        if (doneId !== undefined && doneEvent.data.kind !== 'success') failedIds['k:' + String(doneId)] = true;
      }
      var found = null;
      for (i = 0; i < events.length; i += 1) {
        var runEvent = unwrapEvent(events[i]);
        if (!runEvent || runEvent.type !== 'command/run' || !isRecord(runEvent.data)) continue;
        if (runEvent.data.name !== 'wf-tier') continue;
        var cap = normalizeTierCap(runEvent.data.args !== undefined ? runEvent.data.args : runEvent.data.rawInput);
        if (cap === null) continue;
        var runId = runEvent.data.commandId;
        if (runId !== undefined && failedIds['k:' + String(runId)] === true) continue;
        found = cap;
      }
      return found || fallback;
    }

    function matchTier(text) {
      if (typeof text !== 'string' || text === '') return null;
      var window = text.length > 4000 ? text.slice(-4000) : text;
      var best = null;
      var bestIndex = -1;
      var patterns = [
        { re: /(快速|标准|深入)\s*档/g, group: 1 },
        { re: /档位\s*[:：是为]?\s*(快速|标准|深入)/g, group: 1 },
      ];
      for (var i = 0; i < patterns.length; i += 1) {
        var pattern = patterns[i];
        var match = pattern.re.exec(window);
        while (match !== null) {
          if (match.index >= bestIndex) {
            bestIndex = match.index;
            best = match[pattern.group];
          }
          match = pattern.re.exec(window);
        }
      }
      if (best === null) return null;
      for (var t = 0; t < TIERS.length; t += 1) {
        if (TIERS[t].label === best) return TIERS[t].id;
      }
      return null;
    }

    /** Latest per-task tier the model declared for itself, or `null`. */
    function modelTierOf(events) {
      if (!Array.isArray(events)) return null;
      for (var j = events.length - 1; j >= 0; j -= 1) {
        var candidate = events[j];
        if (!candidate) continue;
        if (candidate.type !== 'assistant/message' && candidate.type !== 'assistant/attempt') continue;
        var declared = matchTier(assistantText(candidate));
        if (declared !== null) return { id: declared, source: 'model' };
      }
      return null;
    }

    function tierLabel(id) {
      for (var i = 0; i < TIERS.length; i += 1) {
        if (TIERS[i].id === id) return TIERS[i].label;
      }
      return id;
    }

    function tierHint(id) {
      for (var i = 0; i < TIERS.length; i += 1) {
        if (TIERS[i].id === id) return TIERS[i].hint;
      }
      return '';
    }

    function deriveView(events, snapshot) {
      var preset = presetOf(events);
      var workflow = preset === WORKFLOW_PRESET;
      var turn = latestTurn(events);
      // Host facts are merged only into a session this client already considers
      // a Workflow session: a snapshot claiming otherwise must not put guard
      // numbers on screen for a session the events say is something else.
      var host = workflow && isRecord(snapshot) && snapshot.workflow === true ? snapshot : null;
      var chain = null;
      if (host !== null && isRecord(host.chain)) {
        chain = {
          steers: integer(host.chain.steers) === undefined ? null : host.chain.steers,
          capped: host.chain.capped === true,
          lastRule: typeof host.chain.lastRule === 'string' ? host.chain.lastRule : null,
          limit: integer(host.chain.limit) === undefined ? null : host.chain.limit,
          source: 'host',
        };
      }
      var modelTier = modelTierOf(events);
      var capFallback = host !== null && typeof host.tierCap === 'string' ? host.tierCap : undefined;
      return {
        preset: preset,
        workflow: workflow,
        turn: turn,
        summary: turn === null ? null : summarizeTurn(events, turn),
        tierCap: tierCapOf(events, capFallback),
        modelTier: modelTier,
        tier: modelTier,
        chain: chain,
        eventChain: eventChain(events),
        context: host !== null && isRecord(host.context) ? host.context : null,
        options: host !== null && isRecord(host.options) ? host.options : null,
        telemetry: host !== null && isRecord(host.telemetry) ? host.telemetry : null,
      };
    }

    /* ─────────────────────────── session access ─────────────────────────── */

    var accesses = typeof WeakMap === 'function' ? new WeakMap() : null;

    function sessionAccessOf(ctx) {
      if (accesses === null) return createSessionAccess(ctx);
      var existing = accesses.get(ctx);
      if (existing === undefined) {
        existing = createSessionAccess(ctx);
        accesses.set(ctx, existing);
      }
      return existing;
    }

    function sessionsOf(ctx) {
      var service = serviceOf(ctx, 'sessions');
      return service === undefined ? null : service;
    }

    function createSessionAccess(ctx) {
      var held = {};
      return {
        acquire: function (sessionId) {
          if (typeof sessionId !== 'string' || sessionId === '') return null;
          var sessions = sessionsOf(ctx);
          if (sessions === null) return null;
          try {
            var borrowed = typeof sessions.binding === 'function' ? sessions.binding(sessionId) : undefined;
            if (borrowed) return { binding: borrowed, owned: false, release: function () {} };
          } catch (error) {
            // Fall through to an owned reference.
          }
          if (typeof sessions.retain !== 'function') return null;
          var record = held[sessionId];
          if (record === undefined) {
            var reference;
            try {
              reference = sessions.retain(sessionId, { source: REFERENCE_SOURCE });
            } catch (error) {
              return null;
            }
            if (!reference || !reference.binding) {
              try {
                if (reference && typeof reference.release === 'function') reference.release();
              } catch (error) {
                // Nothing to release.
              }
              return null;
            }
            record = { reference: reference, count: 0 };
            held[sessionId] = record;
          }
          record.count += 1;
          var released = false;
          return {
            binding: record.reference.binding,
            owned: true,
            release: function () {
              if (released) return;
              released = true;
              record.count -= 1;
              if (record.count > 0) return;
              delete held[sessionId];
              try {
                if (typeof record.reference.release === 'function') record.reference.release();
              } catch (error) {
                // Releasing must never break a render.
              }
            },
          };
        },
      };
    }

    var EMPTY_WINDOW = { entries: [], hasMore: false, revision: 0 };

    function windowOf(binding) {
      if (!binding || !binding.eventSource || typeof binding.eventSource.getSnapshot !== 'function') return EMPTY_WINDOW;
      try {
        return binding.eventSource.getSnapshot() || EMPTY_WINDOW;
      } catch (error) {
        return EMPTY_WINDOW;
      }
    }

    function subscribeWindow(binding, onChange) {
      var noop = function () {};
      if (!binding || !binding.eventSource || typeof binding.eventSource.subscribe !== 'function') return noop;
      try {
        return binding.eventSource.subscribe(onChange) || noop;
      } catch (error) {
        return noop;
      }
    }

    function fetchSnapshot(sessionId) {
      var doFetch = typeof fetch === 'function' ? fetch : null;
      if (doFetch === null || typeof sessionId !== 'string' || sessionId === '') return Promise.resolve(null);
      var pending;
      try {
        pending = doFetch(SNAPSHOT_ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: sessionId, telemetry: false }),
        });
      } catch (error) {
        return Promise.resolve(null);
      }
      return Promise.resolve(pending)
        .then(function (response) {
          if (!response || response.ok !== true || typeof response.json !== 'function') return null;
          return response.json();
        })
        .then(function (payload) {
          if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.value)) return null;
          return payload.value;
        })
        .catch(function () {
          return null;
        });
    }

    /** Manual export of the session's latest exit_plan_mode plan to a local .md file. */
    function exportLatestPlan(sessionId, exportPath) {
      if (typeof sessionId !== 'string' || sessionId === '') {
        return Promise.resolve({ ok: false, error: '没有可导出的会话' });
      }
      var body = { sessionId: sessionId, action: 'export-plan' };
      if (typeof exportPath === 'string' && exportPath.trim() !== '') body.path = exportPath.trim();
      return Promise.resolve().then(function () {
        var doFetch = typeof fetch === 'function' ? fetch : null;
        if (doFetch === null) throw new Error('当前浏览器不支持 fetch');
        return doFetch(SNAPSHOT_ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      }).then(function (response) {
        if (!response || typeof response.json !== 'function') return { ok: false, error: '导出请求无响应' };
        return response.json().then(function (payload) {
          if (isRecord(payload) && payload.ok === true && isRecord(payload.value) && typeof payload.value.path === 'string') {
            return { ok: true, value: payload.value };
          }
          var msg = isRecord(payload) && isRecord(payload.error) && typeof payload.error.message === 'string'
            ? payload.error.message
            : '导出失败（HTTP ' + String(response.status || 0) + '）';
          return { ok: false, error: msg };
        });
      }, function (error) {
        return { ok: false, error: messageOf(error) || '导出请求失败' };
      });
    }

    /* ─────────────────────────── hooks ─────────────────────────── */

    function useSessionAccess(ctx, sessionId) {
      var access = React.useMemo(function () {
        return sessionAccessOf(ctx).acquire(sessionId);
      }, [ctx, sessionId]);
      React.useEffect(function () {
        return function () {
          if (access) access.release();
        };
      }, [access]);
      return access;
    }

    function useEventWindow(binding) {
      var subscribe = React.useCallback(function (onChange) {
        return subscribeWindow(binding, onChange);
      }, [binding]);
      var getSnapshot = React.useCallback(function () {
        return windowOf(binding);
      }, [binding]);
      var external = typeof React.useSyncExternalStore === 'function'
        ? React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
        : getSnapshot();
      return external;
    }

    function useHostSnapshot(sessionId, turnKey, extraKey) {
      var state = React.useState({ sessionId: null, value: null });
      var value = state[0];
      var setValue = state[1];
      React.useEffect(function () {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined;
        var cancelled = false;
        var load = function () {
          fetchSnapshot(sessionId).then(function (next) {
            if (!cancelled) setValue({ sessionId: sessionId, value: next });
          });
        };
        load();
        var timer = setInterval(load, SNAPSHOT_POLL_MS);
        return function () {
          cancelled = true;
          clearInterval(timer);
        };
      }, [sessionId, turnKey, extraKey]);
      return value !== null && value.sessionId === sessionId ? value.value : null;
    }

    function useSessionEvents(ctx, props) {
      var sessionId = props && typeof props.sessionId === 'string' ? props.sessionId : '';
      var access = useSessionAccess(ctx, sessionId);
      var binding = access ? access.binding : null;
      var windowSnapshot = useEventWindow(binding);
      var events = React.useMemo(function () {
        return durableEvents(windowSnapshot ? windowSnapshot.entries : undefined);
      }, [windowSnapshot]);
      return { sessionId: sessionId, access: access, binding: binding, events: events };
    }

    function useWorkflowSession(ctx, props, extraKey) {
      var session = useSessionEvents(ctx, props);
      var turn = latestTurn(session.events);
      var snapshot = useHostSnapshot(session.sessionId, turn, extraKey);
      var view = React.useMemo(function () {
        return deriveView(session.events, snapshot);
      }, [session.events, snapshot]);
      return {
        sessionId: session.sessionId,
        access: session.access,
        binding: session.binding,
        events: session.events,
        view: view,
      };
    }

    /* ───────────────────── shared panel view-store ───────────────────── */

    function createViewStore() {
      var state = { open: false, sessionId: null, anchor: null };
      var triggerElement = null;
      var listeners = [];
      var emit = function () {
        for (var i = 0; i < listeners.length; i += 1) {
          try {
            listeners[i]();
          } catch (error) {
            // One listener's failure must not starve the others.
          }
        }
      };
      return {
        getSnapshot: function () { return state; },
        subscribe: function (listener) {
          if (typeof listener !== 'function') return function () {};
          if (listeners.indexOf(listener) < 0) listeners.push(listener);
          return function () {
            var index = listeners.indexOf(listener);
            if (index >= 0) listeners.splice(index, 1);
          };
        },
        openFor: function (sessionId, anchor) {
          if (typeof sessionId !== 'string' || sessionId === '') return;
          state = { open: true, sessionId: sessionId, anchor: anchor || null };
          emit();
        },
        setTriggerElement: function (el) { triggerElement = el || null; },
        getTriggerElement: function () { return triggerElement; },
        close: function () {
          if (!state.open) return;
          state = { open: false, sessionId: state.sessionId, anchor: state.anchor };
          emit();
        },
        listenerCount: function () { return listeners.length; },
      };
    }

    /** Fallback store when components are invoked directly without `apply`. */
    var fallbackViewStore = createViewStore();

    /** Subscribe to the view-store via `useSyncExternalStore` (or useState fallback). */
    function useViewState(viewStore) {
      var fallback = React.useState(viewStore.getSnapshot());
      var fallbackValue = fallback[0];
      var setFallbackValue = fallback[1];
      var subscribe = React.useCallback(function (onChange) {
        return viewStore.subscribe(onChange);
      }, [viewStore]);
      var getSnapshot = React.useCallback(function () {
        return viewStore.getSnapshot();
      }, [viewStore]);
      var useExternal = typeof React.useSyncExternalStore === 'function';
      React.useEffect(function () {
        if (useExternal) return undefined;
        var update = function () { setFallbackValue(viewStore.getSnapshot()); };
        update();
        return viewStore.subscribe(update);
      }, [viewStore, useExternal]);
      var current = useExternal
        ? React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
        : fallbackValue;
      return current;
    }

    /* ───────────────────── command execution helpers ───────────────────── */

    function canCommand(binding) {
      return !!(binding && binding.session && typeof binding.session.command === 'function');
    }

    /** Always returns a Promise for the host's `session.command(line)`. */
    function runCommand(binding, line) {
      try {
        var session = binding && binding.session;
        if (!session || typeof session.command !== 'function') {
          return Promise.reject(new Error('当前会话不可下发命令'));
        }
        return Promise.resolve(session.command(line));
      } catch (error) {
        return Promise.reject(error);
      }
    }

    /** Error text for a failed RemoteResult, or `null` when it succeeded. */
    function commandFailureOf(result) {
      if (!isRecord(result)) return null;
      if (result.ok === false || (result.error !== undefined && result.error !== null)) {
        var err = result.error;
        var detail = '';
        if (typeof err === 'string') detail = err;
        else if (isRecord(err)) {
          if (typeof err.message === 'string' && err.message !== '') detail = err.message;
          else if (typeof err.reason === 'string' && err.reason !== '') detail = err.reason;
          else {
            try { detail = JSON.stringify(err); } catch (ignored) { detail = ''; }
          }
        }
        return detail || '命令执行失败';
      }
      if (result.matched === false || (isRecord(result.value) && result.value.matched === false)) return '命令未匹配';
      return null;
    }

    /**
     * Run a command and report `onDone(errorTextOrNull)` exactly once. Never
     * rejects, so callers never leak an unhandled rejection into the browser.
     */
    function commandNameOfLine(line) {
      if (typeof line !== 'string') return null;
      var match = /^\/([a-z0-9_-]+)/i.exec(line);
      return match ? match[1] : null;
    }

    function commandRunIds(binding) {
      var seen = {};
      var events = durableEvents(windowOf(binding).entries);
      for (var i = 0; i < events.length; i += 1) {
        var ev = events[i];
        if (ev && ev.type === 'command/run' && isRecord(ev.data) && typeof ev.data.commandId === 'string') {
          seen[ev.data.commandId] = true;
        }
      }
      return seen;
    }

    /** Classify the command/done belonging to the run started after `beforeIds`. */
    function commandDoneState(events, line, beforeIds) {
      var name = commandNameOfLine(line);
      var newIds = {};
      var hasNewRun = false;
      for (var i = 0; i < events.length; i += 1) {
        var ev = events[i];
        if (!ev || ev.type !== 'command/run' || !isRecord(ev.data)) continue;
        var id = ev.data.commandId;
        if (typeof id !== 'string' || beforeIds[id] === true) continue;
        if (name !== null && ev.data.name !== name) continue;
        newIds[id] = true;
        hasNewRun = true;
      }
      if (!hasNewRun) return { state: 'unknown' };
      for (var j = 0; j < events.length; j += 1) {
        var d = events[j];
        if (!d || d.type !== 'command/done' || !isRecord(d.data)) continue;
        var cid = d.data.commandId;
        if (typeof cid !== 'string' || newIds[cid] !== true) continue;
        if (d.data.kind !== 'success') {
          return {
            state: 'done',
            ok: false,
            error: typeof d.data.text === 'string' && d.data.text !== '' ? d.data.text : '命令执行失败',
          };
        }
        return { state: 'done', ok: true };
      }
      return { state: 'pending' };
    }

    /**
     * Run a command and report `onDone(errorTextOrNull)` exactly once. Never
     * rejects. A handler returning `{ kind: 'error' }` still resolves the RPC
     * with `{ ok: true, value: { matched: true } }` in DSH 0.4, so we also check
     * the newly logged `command/done` event (waiting briefly only when its
     * `command/run` is already visible in the local event window).
     */
    function invokeCommand(binding, line, onDone, options) {
      var finishOnce = false;
      var finish = function (errText, value) {
        if (finishOnce) return;
        finishOnce = true;
        if (typeof onDone === 'function') onDone(errText, value);
      };
      var beforeIds = commandRunIds(binding);
      var opts = isRecord(options) ? options : {};
      var retries = typeof opts.retries === 'number' ? opts.retries : 12;
      var intervalMs = typeof opts.intervalMs === 'number' ? opts.intervalMs : 50;

      var checkDone = function (attempt) {
        var events = durableEvents(windowOf(binding).entries);
        var state = commandDoneState(events, line, beforeIds);
        if (state.state === 'done') return Promise.resolve(state.ok ? null : state.error);
        if (state.state === 'pending' && attempt < retries) {
          return new Promise(function (resolve) { setTimeout(resolve, Math.max(0, intervalMs)); })
            .then(function () { return checkDone(attempt + 1); });
        }
        // No matching command/run in this local window: trust the RPC envelope.
        return Promise.resolve(null);
      };

      return runCommand(binding, line).then(function (result) {
        var failure = commandFailureOf(result);
        if (failure !== null) {
          finish(failure, result);
          return { ok: false, error: failure };
        }
        return checkDone(0).then(function (doneError) {
          finish(doneError, result);
          return doneError === null ? { ok: true, value: result } : { ok: false, error: doneError };
        });
      }, function (error) {
        var text = messageOf(error);
        if (!text || text === 'undefined') text = '命令执行失败';
        finish(text);
        return { ok: false, error: text };
      });
    }

    function insidePanelChrome(target) {
      if (!target) return false;
      try {
        if (typeof target.closest === 'function' && target.closest('.omw-panel, .omw-trigger')) return true;
      } catch (error) {
        // Fall through to the manual ancestor walk.
      }
      var node = target;
      for (var i = 0; i < 12 && node; i += 1) {
        var cls = typeof node.className === 'string' ? node.className : '';
        var attr = typeof node.getAttribute === 'function'
          ? node.getAttribute('data-omw')
          : (node.dataset ? node.dataset.omw : undefined);
        if (cls.indexOf('omw-panel') >= 0 || cls.indexOf('omw-trigger') >= 0 || attr === 'panel' || attr === 'trigger') return true;
        node = node.parentNode || null;
      }
      return false;
    }

    /* ─────────────────────────── components ─────────────────────────── */

    /** `conversation.input.left` — the single Workflow entry button. */
    function WorkflowTrigger(ctx, props, viewStore) {
      var store = viewStore || fallbackViewStore;
      var state = useWorkflowSession(ctx, props);
      var viewState = useViewState(store);
      React.useEffect(function () {
        if (!state.view.workflow) {
          var snap = store.getSnapshot();
          if (snap.open && snap.sessionId === state.sessionId) store.close();
        }
        return function () {
          var current = store.getSnapshot();
          if (current.open && current.sessionId === state.sessionId) store.close();
        };
      }, [store, state.sessionId, state.view.workflow]);
      if (!state.view.workflow) return null;
      var sessionId = state.sessionId;
      var open = viewState.open === true && viewState.sessionId === sessionId;
      var context = state.view.context;
      var ratio = context && typeof context.ratio === 'number' ? context.ratio : null;
      var threshold = context && typeof context.handoffThreshold === 'number' && context.handoffThreshold > 0 && context.handoffThreshold <= 1
        ? context.handoffThreshold : 0.5;
      var thresholdPercent = Math.round(threshold * 100) + '%';
      return h('button', {
        ref: function (el) {
          if (typeof store.setTriggerElement === 'function') store.setTriggerElement(el);
        },
        type: 'button',
        className: 'omw-trigger' + (open ? ' omw-trigger-open' : ''),
        'data-omw': 'trigger',
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        title: '打开 Workflow 工作台（档位上限、操作、导出计划与验收）',
        onClick: function (event) {
          if (open) {
            store.close();
            return;
          }
          var anchor = { left: 8, top: 0, bottom: 0, right: 0, width: 0, height: 0 };
          try {
            var el = event && event.currentTarget;
            if (el && typeof el.getBoundingClientRect === 'function') {
              var rect = el.getBoundingClientRect();
              if (rect) {
                anchor = {
                  left: typeof rect.left === 'number' ? rect.left : 8,
                  top: typeof rect.top === 'number' ? rect.top : 0,
                  bottom: typeof rect.bottom === 'number' ? rect.bottom : (typeof rect.top === 'number' ? rect.top : 0),
                  right: typeof rect.right === 'number' ? rect.right : 0,
                  width: typeof rect.width === 'number' ? rect.width : 0,
                  height: typeof rect.height === 'number' ? rect.height : 0,
                };
              }
            }
          } catch (error) {
            // Default anchor corner is fine.
          }
          store.openFor(sessionId, anchor);
        },
      }, [
        h('span', { key: 'label', className: 'omw-trigger-label' }, '工作流 · ' + tierLabel(state.view.tierCap)),
        ratio !== null && ratio >= threshold
          ? h('span', { key: 'dot', className: 'omw-trigger-dot', title: '上下文已达 ' + thresholdPercent + '，建议交接新会话' })
          : null,
      ]);
    }

    function tierTabNode(activeCap, view, canIssue, onChooseTier, onHandoff, tierBusy) {
      var segButtons = [];
      for (var i = 0; i < TIERS.length; i += 1) {
        (function (tier) {
          var on = activeCap === tier.id;
          segButtons.push(h('button', {
            key: tier.id,
            type: 'button',
            className: 'omw-tier-seg omw-tier-btn' + (on ? ' omw-tier-on' : ''),
            'data-tier': tier.id,
            'aria-pressed': on,
            disabled: !canIssue,
            title: tier.hint,
            onClick: function () { onChooseTier(tier.id, tier.label); },
          }, tier.label));
        })(TIERS[i]);
      }

      var context = isRecord(view.context) ? view.context : {};
      var ratio = typeof context.ratio === 'number' && isFinite(context.ratio) ? context.ratio : null;
      var threshold = typeof context.handoffThreshold === 'number' && context.handoffThreshold > 0 && context.handoffThreshold <= 1
        ? context.handoffThreshold : 0.5;
      var thresholdPercent = Math.round(threshold * 100) + '%';
      var percentText = ratio === null ? '统计中' : Math.round(ratio * 100) + '%';
      var barPercent = ratio === null ? 0 : Math.max(0, Math.min(100, Math.round(ratio * 100)));
      var modelText = view.modelTier === null ? '未声明' : tierLabel(view.modelTier.id) + '档';

      return h('div', { className: 'omw-page omw-tier-page', 'data-page': 'tier' }, [
        h('div', { key: 'hero', className: 'omw-cap-hero' }, [
          h('div', { key: 'label', className: 'omw-cap-label' }, '本对话档位上限（最多用到）'),
          h('div', { key: 'value', className: 'omw-cap-value', 'data-omw': 'cap-value' }, tierLabel(activeCap)),
        ]),
        h('div', { key: 'hint', className: 'omw-hint' }, tierHint(activeCap)),
        h('div', { key: 'seg', className: 'omw-tier-group omw-tier-seg', role: 'group', 'aria-label': '档位上限' }, segButtons),
        tierBusy ? h('div', { key: 'busy', className: 'omw-muted', 'data-omw': 'tier-busy' }, '正在应用档位…') : null,
        h('div', { key: 'allowed', className: 'omw-muted omw-allowed' }, TIER_ALLOWED_TEXT[activeCap] || TIER_ALLOWED_TEXT.standard),
        h('div', { key: 'model', className: 'omw-model-tier', 'data-omw': 'model-tier' }, '本任务模型判断：' + modelText),

        h('div', { key: 'context', className: 'omw-card omw-context-card' }, [
          h('div', { key: 'head', className: 'omw-context-head' }, [
            h('span', { key: 'label' }, '上下文占用'),
            h('b', { key: 'value', className: ratio !== null && ratio >= threshold ? 'omw-warn' : '' }, percentText),
          ]),
          h('div', { key: 'bar', className: 'omw-progress', role: 'progressbar', 'aria-valuenow': barPercent, 'aria-valuemin': 0, 'aria-valuemax': 100 },
            h('div', { className: 'omw-progress-fill', style: { width: barPercent + '%' } })),
          h('div', { key: 'threshold', className: 'omw-muted' }, '交接阈值 ' + thresholdPercent + '（达到后建议新开会话继续；自动压缩已关闭，可手动 /compact）'),
          ratio !== null && ratio >= threshold
            ? h('div', { key: 'warn', className: 'omw-context-warn' }, [
                h('div', { key: 'tip', className: 'omw-warn-text' }, '上下文已达 ' + thresholdPercent + '，建议交接新会话'),
                h('button', {
                  key: 'btn',
                  type: 'button',
                  className: 'omw-handoff-now',
                  'data-command': '/wf-handoff',
                  disabled: !canIssue,
                  onClick: function () { onHandoff('/wf-handoff'); },
                }, '立即交接'),
              ])
            : null,
        ]),
      ]);
    }

    /** Multi-line hover tooltip: command + skill/source + plain-language intro. */
    function actionTooltip(item) {
      var target = item.skill !== undefined ? '对应技能：' + item.skill : item.source;
      var effect = item.silent === true
        ? '点击效果：只执行控制命令，不向模型发送消息、不唤醒模型。'
        : '点击效果：加载上述技能并作为用户指令发给模型执行。';
      return item.label + '  ·  ' + item.command + '\n' + target + '\n' + item.hint + '\n' + effect;
    }

    function actionTabNode(canIssue, onRun) {
      var buttons = [];
      for (var i = 0; i < ACTION_ITEMS.length; i += 1) {
        (function (item) {
          buttons.push(h('button', {
            key: item.command,
            type: 'button',
            className: 'omw-action-btn',
            'data-command': item.command,
            disabled: !canIssue,
            title: actionTooltip(item),
            onClick: function () { onRun(item.command); },
          }, item.label));
        })(ACTION_ITEMS[i]);
      }
      return h('div', { className: 'omw-page omw-action-page', 'data-page': 'action' }, [
        canIssue ? null : h('div', { key: 'nope', className: 'omw-muted omw-cannot' }, '当前会话不可下发命令'),
        h('div', { key: 'grid', className: 'omw-action-grid' }, buttons),
      ]);
    }

    function acceptTabNode(view) {
      var summary = view.summary;
      var rows = [];
      rows.push(h('div', { key: 'turn', className: 'omw-kv' }, [
        h('span', { key: 'k' }, '当前轮次'),
        h('b', { key: 'v' }, view.turn === null || summary === null ? '暂无轮次' : '第 ' + summary.turn + ' 轮'),
      ]));

      if (summary !== null) {
        rows.push(h('div', { key: 'mut', className: 'omw-kv' }, [
          h('span', { key: 'k' }, '文件改动'),
          h('b', { key: 'v', className: summary.mutationCount > 0 ? '' : 'omw-muted' },
            summary.mutationCount > 0
              ? summary.mutationCount + ' 处' + (summary.documentationOnly ? '（仅文档）' : '')
              : '无改动'),
        ]));
        if (summary.mutatedFiles.length > 0) {
          rows.push(h('div', { key: 'files', className: 'omw-files', title: summary.mutatedFiles.join('\n') },
            clip(summary.mutatedFiles.join('、'), 200)));
        }
        var verified = summary.verified;
        rows.push(h('div', { key: 'verify', className: 'omw-kv omw-verify-line' }, [
          h('span', { key: 'k' }, '最后强验证'),
          h('b', { key: 'v', className: verified === null ? 'omw-warn' : 'omw-ok' },
            verified === null
              ? '未验证'
              : clip(String(verified.command), 80) + '（退出码 ' + String(verified.exitCode) + '）'),
        ]));
        rows.push(h('div', { key: 'steer', className: 'omw-kv' }, [
          h('span', { key: 'k' }, '本轮守卫打回'),
          h('b', { key: 'v', className: summary.guardSteers > 0 ? 'omw-warn' : 'omw-muted' }, String(summary.guardSteers) + ' 次'),
        ]));
      } else {
        rows.push(h('div', { key: 'empty-verify', className: 'omw-kv' }, [
          h('span', { key: 'k' }, '最后强验证'),
          h('b', { key: 'v', className: 'omw-muted' }, '未验证'),
        ]));
      }

      var chain = view.chain;
      var steersText = '';
      if (chain !== null && chain.steers !== null) {
        steersText = 'steer 链 ' + String(chain.steers)
          + (chain.limit === null ? '' : '/' + String(chain.limit))
          + (chain.capped ? '（已封顶）' : '');
      } else {
        var evSteers = view.eventChain ? view.eventChain.steers : 0;
        var limit = view.options && integer(view.options.maxSteersPerChain) !== undefined ? view.options.maxSteersPerChain : null;
        var capped = limit !== null && evSteers >= limit;
        steersText = 'steer 链 ' + String(evSteers) + (limit === null ? '' : '/' + String(limit)) + (capped ? '（已达上限）' : '');
      }
      rows.push(h('div', { key: 'chain', className: 'omw-kv omw-chain-line' }, [
        h('span', { key: 'k' }, 'Steer 链'),
        h('b', { key: 'v', className: steersText.indexOf('封顶') >= 0 || steersText.indexOf('上限') >= 0 ? 'omw-warn' : '' }, steersText),
      ]));

      if (view.telemetry !== null) {
        var telemetry = view.telemetry;
        var summaryText = '决策 ' + String(telemetry.decisions === undefined ? 0 : telemetry.decisions)
          + ' · steer ' + String(telemetry.steers === undefined ? 0 : telemetry.steers)
          + (telemetry.chainCaps === undefined ? '' : ' · 封顶 ' + String(telemetry.chainCaps));
        rows.push(h('div', { key: 'telemetry', className: 'omw-kv omw-telemetry-line' }, [
          h('span', { key: 'k' }, '守卫遥测'),
          h('b', { key: 'v' }, summaryText),
        ]));
      }

      return h('div', { className: 'omw-page omw-accept-page', 'data-page': 'accept' }, rows);
    }

    /**
     * `shell.overlay` — the Workflow workbench dialog. Hooks all run before
     * the `open` / `workflow` guards; bottom edge is anchored 8px above the
     * trigger button so switching tabs never detaches the popover.
     */
    function WorkflowPanel(ctx, props, viewStore) {
      var store = viewStore || fallbackViewStore;
      var viewState = useViewState(store);
      var open = viewState.open === true;
      var panelSessionId = open && typeof viewState.sessionId === 'string' ? viewState.sessionId : '';
      var tabState = React.useState('tier');
      var tab = tabState[0];
      var setTab = tabState[1];
      var optimisticState = React.useState(null);
      var optimisticCap = optimisticState[0];
      var setOptimisticCap = optimisticState[1];
      var tierBusyState = React.useState(false);
      var tierBusy = tierBusyState[0];
      var setTierBusy = tierBusyState[1];
      var errorState = React.useState(null);
      var errorMessage = errorState[0];
      var setErrorMessage = errorState[1];
      var exportPathState = React.useState('');
      var exportPath = exportPathState[0];
      var setExportPath = exportPathState[1];
      var exportBusyState = React.useState(false);
      var exportBusy = exportBusyState[0];
      var setExportBusy = exportBusyState[1];
      var noticeState = React.useState(null);
      var noticeMessage = noticeState[0];
      var setNoticeMessage = noticeState[1];
      var refreshState = React.useState(0);
      var refreshNonce = refreshState[0];
      var setRefreshNonce = refreshState[1];
      var closeRef = React.useRef(null);
      var clearTimerRef = React.useRef(null);
      var state = useWorkflowSession(ctx, { sessionId: panelSessionId }, refreshNonce);

      React.useEffect(function () {
        setTab('tier');
        setOptimisticCap(null);
        setTierBusy(false);
        setErrorMessage(null);
        setExportPath('');
        setExportBusy(false);
        setNoticeMessage(null);
        return function () {
          if (clearTimerRef.current !== null) {
            clearTimeout(clearTimerRef.current);
            clearTimerRef.current = null;
          }
        };
      }, [panelSessionId]);

      React.useEffect(function () {
        if (optimisticCap !== null && state.view.tierCap === optimisticCap) {
          if (clearTimerRef.current !== null) {
            clearTimeout(clearTimerRef.current);
            clearTimerRef.current = null;
          }
          setOptimisticCap(null);
        }
      }, [state.view.tierCap, optimisticCap]);

      React.useEffect(function () {
        if (open && closeRef.current && typeof closeRef.current.focus === 'function') {
          try { closeRef.current.focus(); } catch (ignored) {}
        }
      }, [open, panelSessionId]);

      React.useEffect(function () {
        if (!open) return undefined;
        var doc = typeof document === 'undefined' ? null : document;
        if (!doc || typeof doc.addEventListener !== 'function') return undefined;
        var onMouseDown = function (event) {
          if (insidePanelChrome(event && event.target)) return;
          store.close();
        };
        var onKeyDown = function (event) {
          if (event && event.key === 'Escape') {
            var triggerEl = typeof store.getTriggerElement === 'function' ? store.getTriggerElement() : null;
            store.close();
            if (triggerEl && typeof triggerEl.focus === 'function') {
              try { triggerEl.focus({ preventScroll: true }); } catch (ignored) {}
            }
          }
        };
        var onResize = function () { store.close(); };
        doc.addEventListener('mousedown', onMouseDown);
        doc.addEventListener('keydown', onKeyDown);
        var win = typeof window === 'undefined' ? null : window;
        if (win && typeof win.addEventListener === 'function') win.addEventListener('resize', onResize);
        return function () {
          if (typeof doc.removeEventListener === 'function') {
            doc.removeEventListener('mousedown', onMouseDown);
            doc.removeEventListener('keydown', onKeyDown);
          }
          if (win && typeof win.removeEventListener === 'function') win.removeEventListener('resize', onResize);
        };
      }, [open, store]);

      var chooseTier = function (tierId, label) {
        if (tierBusy) return;
        if (!canCommand(state.binding)) {
          setErrorMessage('当前会话不可下发命令');
          return;
        }
        setErrorMessage(null);
        if (clearTimerRef.current !== null) clearTimeout(clearTimerRef.current);
        setOptimisticCap(tierId);
        setTierBusy(true);
        invokeCommand(state.binding, '/wf-tier ' + label, function (errorText) {
          setTierBusy(false);
          if (errorText !== null) {
            if (clearTimerRef.current !== null) clearTimeout(clearTimerRef.current);
            clearTimerRef.current = null;
            setOptimisticCap(null);
            setErrorMessage(errorText);
            return;
          }
          setRefreshNonce(function (count) { return count + 1; });
          clearTimerRef.current = setTimeout(function () {
            clearTimerRef.current = null;
            setOptimisticCap(null);
          }, 3000);
          if (clearTimerRef.current && typeof clearTimerRef.current.unref === 'function') clearTimerRef.current.unref();
        });
      };

      var runAction = function (line) {
        if (!canCommand(state.binding)) {
          setErrorMessage('当前会话不可下发命令');
          return;
        }
        setErrorMessage(null);
        setNoticeMessage(null);
        invokeCommand(state.binding, line, function (errorText) {
          if (errorText !== null) {
            setErrorMessage(errorText);
            return;
          }
          setRefreshNonce(function (count) { return count + 1; });
          store.close();
        });
      };

      var runExport = function () {
        if (exportBusy) return;
        setErrorMessage(null);
        setNoticeMessage(null);
        setExportBusy(true);
        exportLatestPlan(state.sessionId, exportPath).then(function (outcome) {
          setExportBusy(false);
          if (outcome && outcome.ok === true) {
            setNoticeMessage('已导出到：' + outcome.value.path);
            setErrorMessage(null);
          } else {
            setErrorMessage(outcome && outcome.error ? outcome.error : '导出失败');
            setNoticeMessage(null);
          }
        });
      };

      if (!open || panelSessionId === '') return null;
      var view = state.view;
      if (!view.workflow) return null;

      var anchor = isRecord(viewState.anchor) ? viewState.anchor : {};
      var winWidth = (typeof window !== 'undefined' && window.innerWidth) || 1024;
      var winHeight = (typeof window !== 'undefined' && window.innerHeight) || 768;
      var anchorTop = typeof anchor.top === 'number'
        ? anchor.top
        : (typeof anchor.bottom === 'number' ? anchor.bottom - 28 : winHeight - 40);
      var anchorLeft = typeof anchor.left === 'number' ? anchor.left : 8;
      var panelLeft = Math.max(8, Math.min(anchorLeft, winWidth - 336));
      var panelBottom = Math.max(8, winHeight - anchorTop + 8);
      var maxPanelHeight = Math.max(160, anchorTop - 16);

      var tabButtons = [];
      for (var t = 0; t < PANEL_TABS.length; t += 1) {
        (function (entry) {
          var active = tab === entry.id;
          tabButtons.push(h('button', {
            key: entry.id,
            id: 'omw-tab-' + entry.id,
            type: 'button',
            className: 'omw-tab' + (active ? ' omw-tab-on' : ''),
            role: 'tab',
            'data-tab': entry.id,
            'aria-controls': 'omw-tabpanel-' + entry.id,
            'aria-selected': active,
            onClick: function () {
              setTab(entry.id);
              setErrorMessage(null);
            },
          }, entry.label));
        })(PANEL_TABS[t]);
      }

      var activeCap = optimisticCap || view.tierCap;
      var canIssue = canCommand(state.binding);
      var page = tab === 'action'
        ? actionTabNode(canIssue, runAction)
        : (tab === 'accept' ? acceptTabNode(view) : tierTabNode(activeCap, view, canIssue && !tierBusy, chooseTier, runAction, tierBusy));

      var exportBox = tab === 'action'
        ? h('div', { key: 'export-box', className: 'omw-export-box', 'data-omw': 'export-box' }, [
            h('div', { key: 'head', className: 'omw-section-title' }, '导出原生评审过的计划（手动触发，不自动写项目目录）'),
            h('input', {
              key: 'input',
              type: 'text',
              className: 'omw-export-input',
              'data-omw': 'export-path',
              'aria-label': '导出路径（可选）',
              title: '导出路径说明\n可填一个绝对 .md 文件路径或目录路径；留空则保存到本机 ~/.dsh/oh-my-workflow/plans/ 目录（不在项目仓库里）。',
              placeholder: '绝对 .md 路径或目录；留空写到 ~/.dsh/oh-my-workflow/plans/',
              value: exportPath,
              disabled: exportBusy,
              onChange: function (event) { setExportPath(event && event.target ? event.target.value : ''); },
            }),
            h('button', {
              key: 'btn',
              type: 'button',
              className: 'omw-export-btn',
              'data-omw': 'export-plan',
              title: '导出最近计划为 .md  ·  手动本地保存\n把本会话最近一次通过 exit_plan_mode 提交的原生评审计划原文保存成本地 .md 文件。\n只有手动点击才会写文件，绝不自动写项目目录；同名文件自动加序号，绝不覆盖旧文件。',
              disabled: !canIssue || exportBusy,
              onClick: runExport,
            }, exportBusy ? '导出中…' : '导出最近计划为 .md'),
            h('div', { key: 'tip', className: 'omw-muted' }, '取本会话最近一次 exit_plan_mode 提交的 Markdown；同名文件自动加序号，绝不覆盖旧文件。'),
          ])
        : null;

      return h('div', {
        className: 'omw-panel',
        role: 'dialog',
        'aria-label': 'Workflow 工作台',
        'data-omw': 'panel',
        style: { left: panelLeft, bottom: panelBottom, width: 328, maxHeight: maxPanelHeight },
      }, [
        h('div', { key: 'topbar', className: 'omw-topbar' }, [
          h('div', { key: 'tabs', className: 'omw-tabs', role: 'tablist' }, tabButtons),
          h('button', {
            key: 'close',
            ref: closeRef,
            type: 'button',
            className: 'omw-close',
            'aria-label': '关闭面板',
            onClick: function () { store.close(); },
          }, '×'),
        ]),
        errorMessage !== null
          ? h('div', { key: 'error', className: 'omw-error', role: 'alert' }, errorMessage)
          : null,
        noticeMessage !== null && tab === 'action'
          ? h('div', { key: 'notice', className: 'omw-export-ok', role: 'status', 'data-omw': 'export-result' }, noticeMessage)
          : null,
        h('div', {
          key: 'tabpanel',
          id: 'omw-tabpanel-' + tab,
          role: 'tabpanel',
          'aria-labelledby': 'omw-tab-' + tab,
          className: 'omw-panel-body',
        }, [page, exportBox]),
      ]);
    }

    /**
     * `conversation.chat.commandview` — a readable `/wf-*` row keyed by command
     * name (the command name itself proves it belongs to Workflow).
     */
    function CommandRow(ctx, props) {
      var session = useSessionEvents(ctx, props);
      var node = props && isRecord(props.node) ? props.node : null;
      if (node === null) return null;
      var name = typeof node.name === 'string' ? node.name : '';
      if (name === '' || name.indexOf('wf-') !== 0) return null;
      var preset = presetOf(session.events);
      if (preset !== null && preset !== WORKFLOW_PRESET) return null;
      var outcome = isRecord(node.outcome) ? node.outcome : null;
      var status = outcome === null ? 'running' : (outcome.kind === 'error' ? 'error' : 'ok');
      var args = typeof node.args === 'string' ? node.args.trim() : '';
      var text = outcome !== null && typeof outcome.text === 'string' ? outcome.text : '';
      var statusLabel = status === 'running' ? '执行中' : (status === 'error' ? '失败' : '完成');

      return h('div', {
        className: 'omw-command omw-command-' + status,
        'data-omw': 'command',
        'data-command': name,
      }, [
        h('div', { key: 'head', className: 'omw-command-head' }, [
          h('code', { key: 'name', className: 'omw-command-name' }, '/' + name),
          args === '' ? null : h('span', { key: 'args', className: 'omw-command-args' }, clip(args, 120)),
          h('span', { key: 'status', className: 'omw-command-status' }, statusLabel),
        ]),
        text === '' ? null : h('div', { key: 'text', className: 'omw-command-text' }, clip(text, 400)),
      ]);
    }

    /* ─────────────────────────── styles ─────────────────────────── */

    var CSS = [
      '.omw-trigger{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:12px;line-height:20px;',
      'padding:2px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));',
      'background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.1));color:var(--dsw-alias-label-primary,#e9ecf1);cursor:pointer;}',
      '.omw-trigger:hover,.omw-trigger-open{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.22));}',
      '.omw-trigger-dot{width:7px;height:7px;border-radius:50%;background:#f59e0b;display:inline-block;flex:none;box-shadow:0 0 0 2px rgba(245,158,11,.22);}',
      '.omw-panel{position:fixed;pointer-events:auto;z-index:2147483000;padding:14px 14px 12px;margin:0;border-radius:var(--dsw-radius-panel,16px);box-sizing:border-box;',
      'background:var(--dsw-alias-bg-layer-2,#1d212b);color:var(--dsw-alias-label-primary,#e9ecf1);',
      'border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.12));box-shadow:0 22px 56px -14px rgba(0,0,0,.5),0 6px 16px -6px rgba(0,0,0,.28);',
      'font-family:inherit;font-size:12px;line-height:1.5;max-height:calc(100vh - 16px);overflow-y:auto;overscroll-behavior:contain;}',
      '.omw-topbar{display:flex;align-items:center;gap:8px;margin-bottom:10px;}',
      '.omw-topbar .omw-tabs{flex:1;margin-bottom:0;}',
      '.omw-panel-title{font-size:13px;font-weight:600;letter-spacing:.01em;}',
      '.omw-close{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#9ca3af);font-size:18px;line-height:20px;cursor:pointer;padding:0 4px;border-radius:6px;}',
      '.omw-close:hover{color:var(--dsw-alias-label-primary,#fff);background:rgba(127,127,127,.15);}',
      '.omw-tabs{display:flex;gap:3px;padding:3px;margin-bottom:12px;border-radius:11px;background:rgba(127,127,127,.13);}',
      '.omw-tab{flex:1;padding:6px 4px;font:inherit;font-size:12px;font-weight:550;border-radius:8px;border:1px solid transparent;background:transparent;color:inherit;cursor:pointer;}',
      '.omw-tab:hover{background:rgba(127,127,127,.12);}',
      '.omw-tab.omw-tab-on{background:var(--dsw-alias-bg-layer-1,#2b313d);border-color:var(--dsw-alias-border-l2,rgba(255,255,255,.14));font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.18);}',
      '.omw-page{display:flex;flex-direction:column;gap:7px;}',
      '.omw-section-title{font-weight:600;font-size:12px;}',
      '.omw-muted{color:var(--dsw-alias-label-secondary,#9ca3af);font-size:11px;line-height:1.45;}',
      '.omw-hint{font-size:12px;line-height:1.5;padding:8px 9px;border-radius:10px;background:rgba(127,127,127,.1);}',
      '.omw-allowed{margin-top:-2px;}',
      '.omw-model-tier{font-size:12px;font-weight:550;padding:2px 0;}',
      '.omw-tier-group{display:flex;gap:3px;padding:3px;border-radius:11px;background:rgba(127,127,127,.13);margin-top:4px;}',
      '.omw-tier-seg.omw-tier-btn{flex:1;padding:6px 0;font:inherit;font-size:12px;border-radius:8px;border:1px solid transparent;background:transparent;color:inherit;cursor:pointer;}',
      '.omw-tier-seg.omw-tier-btn:hover{background:rgba(127,127,127,.14);}',
      '.omw-tier-seg.omw-tier-btn.omw-tier-on{background:var(--dsw-alias-bg-layer-1,#2b313d);border-color:var(--dsw-alias-state-business-primary,#3b82f6);color:var(--dsw-alias-label-primary,#fff);font-weight:600;}',
      '.omw-tier-seg.omw-tier-btn:disabled{opacity:.5;cursor:not-allowed;}',
      '.omw-card{padding:9px 10px;border-radius:11px;background:rgba(127,127,127,.08);border:1px solid rgba(127,127,127,.14);margin-top:3px;display:flex;flex-direction:column;gap:6px;}',
      '.omw-context-head{display:flex;justify-content:space-between;align-items:baseline;font-size:12px;}',
      '.omw-progress{height:6px;border-radius:999px;background:rgba(127,127,127,.2);overflow:hidden;}',
      '.omw-progress-fill{height:100%;border-radius:999px;background:linear-gradient(90deg,#60a5fa,#3b82f6);transition:width 180ms ease;}',
      '.omw-context-warn{display:flex;flex-direction:column;gap:6px;margin-top:2px;}',
      '.omw-warn{color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 45%,var(--dsw-alias-label-primary,#111827));}',
      '.omw-ok{color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 45%,var(--dsw-alias-label-primary,#111827));}',
      '.omw-warn-text{color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 45%,var(--dsw-alias-label-primary,#111827));font-size:11.5px;font-weight:550;}',
      '.omw-handoff-now{align-self:flex-start;font:inherit;font-size:12px;font-weight:600;padding:5px 12px;border-radius:8px;border:1px solid rgba(245,158,11,.5);background:rgba(245,158,11,.16);color:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#d97706) 40%,var(--dsw-alias-label-primary,#111827));cursor:pointer;}',
      '.omw-handoff-now:hover{background:rgba(245,158,11,.28);}',
      '.omw-action-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;}',
      '.omw-action-btn{font:inherit;font-size:12px;padding:8px 8px;border-radius:10px;text-align:left;cursor:pointer;',
      'border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.1));background:rgba(127,127,127,.09);color:inherit;}',
      '.omw-action-btn:hover:not(:disabled){background:rgba(96,165,250,.16);border-color:rgba(96,165,250,.4);}',
      '.omw-action-btn:disabled{opacity:.45;cursor:not-allowed;}',
      '.omw-kv{display:flex;justify-content:space-between;align-items:baseline;gap:8px;padding:4px 0;border-bottom:1px solid rgba(127,127,127,.1);font-size:12px;}',
      '.omw-kv span{color:var(--dsw-alias-label-secondary,#9ca3af);}',
      '.omw-kv b{font-weight:550;text-align:right;}',
      '.omw-files{font-size:11px;line-height:1.45;color:var(--dsw-alias-label-secondary,#9ca3af);word-break:break-all;padding:2px 0;}',
      '.omw-error{margin:0 0 10px;padding:8px 10px;border-radius:9px;font-size:11.5px;line-height:1.45;color:var(--dsw-alias-state-error-primary,#b91c1c);background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.35);word-break:break-word;}',
      '.omw-cap-hero{display:flex;flex-direction:column;align-items:center;gap:3px;text-align:center;padding:2px 0;}',
      '.omw-cap-label{font-size:11px;color:var(--dsw-alias-label-secondary,#9ca3af);}',
      '.omw-cap-value{font-size:22px;font-weight:700;line-height:1.25;color:var(--dsw-alias-label-primary,#e9ecf1);}',
      '.omw-export-box{display:flex;flex-direction:column;gap:6px;margin-top:8px;padding:9px;border-radius:10px;background:rgba(127,127,127,.08);border:1px solid rgba(127,127,127,.14);}',
      '.omw-export-input{font:inherit;font-size:12px;padding:6px 8px;border-radius:7px;width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2,rgba(127,127,127,.3));background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.1));color:var(--dsw-alias-label-primary,#e9ecf1);}',
      '.omw-export-btn{font:inherit;font-size:12px;font-weight:600;padding:7px 10px;border-radius:8px;border:1px solid var(--dsw-alias-state-business-primary,#3b82f6);background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.1));color:var(--dsw-alias-label-primary,#e9ecf1);cursor:pointer;}',
      '.omw-export-btn:disabled,.omw-export-input:disabled{opacity:.55;cursor:not-allowed;}',
      '.omw-export-ok{margin:0 0 10px;padding:8px 10px;border-radius:9px;font-size:11.5px;line-height:1.45;word-break:break-all;border:1px solid rgba(34,197,94,.3);background:rgba(34,197,94,.1);color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#16a34a) 45%,var(--dsw-alias-label-primary,#111827));}',
      '.omw-command{display:flex;flex-direction:column;gap:2px;font-size:12px;line-height:18px;padding:6px 8px;',
      'border-radius:8px;border:1px solid var(--dsw-alias-border-subtle,#d1d5db);}',
      '.omw-command-head{display:flex;gap:6px;align-items:center;}',
      '.omw-command-name{font-family:var(--dsw-alias-font-mono,monospace);}',
      '.omw-command-args{color:var(--dsw-alias-label-secondary,#6b7280);}',
      '.omw-command-status{margin-left:auto;color:var(--dsw-alias-label-secondary,#6b7280);}',
      '.omw-command-error .omw-command-status{color:var(--dsw-alias-state-error-primary,#b91c1c);}',
      '.omw-command-text{white-space:pre-wrap;color:var(--dsw-alias-label-secondary,#6b7280);}',
    ].join('');

    /** Inject the stylesheet once; a DOM-less host simply gets no styling. */
    function installStyles() {
      var doc = typeof document === 'undefined' ? null : document;
      if (!doc || !doc.head || typeof doc.createElement !== 'function') return false;
      try {
        if (typeof doc.querySelector === 'function') {
          var existing = doc.querySelector('style[data-plugin-css="' + STYLE_ID + '"]');
          if (existing !== null && existing !== undefined) return true;
        }
        var style = doc.createElement('style');
        style.setAttribute('data-plugin-css', STYLE_ID);
        style.textContent = CSS;
        doc.head.appendChild(style);
        return true;
      } catch (error) {
        return false;
      }
    }

    /** Remove this plugin's `<style>` node when the plugin unloads. */
    function removeStyles() {
      var doc = typeof document === 'undefined' ? null : document;
      if (!doc || typeof doc.querySelector !== 'function') return false;
      try {
        var existing = doc.querySelector('style[data-plugin-css="' + STYLE_ID + '"]');
        if (existing === null || existing === undefined) return false;
        if (typeof existing.remove === 'function') existing.remove();
        else if (doc.head && typeof doc.head.removeChild === 'function') doc.head.removeChild(existing);
        return true;
      } catch (error) {
        return false;
      }
    }

    /* ─────────────────────────── plugin wiring ─────────────────────────── */

    function serviceOf(ctx, name) {
      if (!ctx) return undefined;
      try {
        if (typeof ctx.get === 'function') {
          var viaGet = ctx.get(name);
          if (viaGet !== undefined && viaGet !== null) return viaGet;
        }
      } catch (error) {
        // Fall through to the property read.
      }
      try {
        return ctx[name];
      } catch (error) {
        return undefined;
      }
    }

    function registerEntry(ctx, slot, options, render) {
      var slots = serviceOf(ctx, 'slots');
      if (!slots || typeof slots.inject !== 'function' || typeof slots.register !== 'function') {
        return false;
      }
      try {
        slots.inject(slot, function () {
          return slots.register(options, function (props) {
            return render(ctx, props || {});
          });
        });
        return true;
      } catch (error) {
        try {
          if (typeof console !== 'undefined' && console.error) {
            console.error('[' + PACKAGE_ID + '] 注册 ' + slot + ' 失败，该项不会出现：' + messageOf(error));
          }
        } catch (ignored) {
          // A console that throws must not break apply() either.
        }
        return false;
      }
    }

    function apply(ctx) {
      installStyles();
      var effectFn;
      try {
        effectFn = ctx && ctx.effect;
      } catch (error) {
        effectFn = undefined;
      }
      if (typeof effectFn === 'function') {
        try {
          effectFn.call(ctx, function () {
            return function () { removeStyles(); };
          }, PLUGIN_NAME + ': styles');
        } catch (error) {
          // Style cleanup on unload is best-effort.
        }
      }

      var viewStore = createViewStore();
      registerEntry(ctx, SLOTS.trigger, {
        name: SLOTS.trigger,
        id: 'oh-my-workflow.panel-trigger',
        order: 30,
        label: 'Workflow 工作流',
      }, function (innerCtx, props) {
        return WorkflowTrigger(innerCtx, props, viewStore);
      });

      registerEntry(ctx, SLOTS.panel, {
        name: SLOTS.panel,
        id: 'oh-my-workflow.panel',
        order: 910,
        label: 'Workflow 面板',
      }, function (innerCtx, props) {
        return WorkflowPanel(innerCtx, props, viewStore);
      });

      for (var i = 0; i < COMMAND_NAMES.length; i += 1) {
        registerEntry(ctx, SLOTS.commandView, {
          name: SLOTS.commandView,
          key: COMMAND_NAMES[i],
        }, CommandRow);
      }
      return viewStore;
    }

    exports.name = PLUGIN_NAME;
    exports.inject = ['slots', 'sessions'];
    exports.apply = apply;

    /** Test seams: pure functions and the renderers, with no runtime effect. */
    exports.__internals = {
      PACKAGE_ID: PACKAGE_ID,
      PLUGIN_NAME: PLUGIN_NAME,
      WORKFLOW_PRESET: WORKFLOW_PRESET,
      SNAPSHOT_ROUTE: SNAPSHOT_ROUTE,
      SNAPSHOT_POLL_MS: SNAPSHOT_POLL_MS,
      SLOTS: SLOTS,
      COMMAND_NAMES: COMMAND_NAMES,
      TIERS: TIERS,
      ACTION_ITEMS: ACTION_ITEMS,
      actionTooltip: actionTooltip,
      PANEL_TABS: PANEL_TABS,
      MUTATION_TOOLS: MUTATION_TOOLS,
      OFFICIAL_MUTATION_TOOLS: OFFICIAL_MUTATION_TOOLS,
      CHECK_TOOLS: CHECK_TOOLS,
      CSS: CSS,
      STYLE_ID: STYLE_ID,
      durableEvents: durableEvents,
      presetOf: presetOf,
      isWorkflowSession: isWorkflowSession,
      attributeTurns: attributeTurns,
      latestTurn: latestTurn,
      eventsOfTurn: eventsOfTurn,
      toolOutcomes: toolOutcomes,
      mutationFact: mutationFact,
      onlyDocumentation: onlyDocumentation,
      shellFact: shellFact,
      classifyCommand: classifyCommand,
      summarizeTurn: summarizeTurn,
      eventChain: eventChain,
      tierCapOf: tierCapOf,
      modelTierOf: modelTierOf,
      matchTier: matchTier,
      tierLabel: tierLabel,
      tierHint: tierHint,
      deriveView: deriveView,
      serviceOf: serviceOf,
      sessionsOf: sessionsOf,
      createSessionAccess: createSessionAccess,
      windowOf: windowOf,
      fetchSnapshot: fetchSnapshot,
      exportLatestPlan: exportLatestPlan,
      commandDoneState: commandDoneState,
      installStyles: installStyles,
      removeStyles: removeStyles,
      runCommand: runCommand,
      invokeCommand: invokeCommand,
      commandFailureOf: commandFailureOf,
      canCommand: canCommand,
      createViewStore: createViewStore,
      useWorkflowSession: useWorkflowSession,
      WorkflowTrigger: WorkflowTrigger,
      WorkflowPanel: WorkflowPanel,
      CommandRow: CommandRow,
    };

    return module.exports;
  },
});
