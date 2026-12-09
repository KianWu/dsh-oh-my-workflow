/**
 * dsh-oh-my-workflow — client half.
 *
 * Hand-written plain JavaScript, no build step: this file IS the artifact the
 * host serves, so every module-body side effect (including the stylesheet)
 * lives inside the factory closure and runs at materialization, never at
 * script execution.
 *
 * What it adds to a Workflow session, and nothing else:
 *
 *   conversation.composer.dock        状态条：档位、本轮证据、steer 链、补验证按钮
 *   conversation.input.left           档位芯片：快速 / 标准 / 深入（只下发指令）
 *   conversation.chat.turnTail        每轮证据卡
 *   conversation.chat.commandview     `/wf-*` 命令行（按命令名 keyed）
 *   conversation.chat.assistant-actions  「转为工单」「交接」
 *
 * Subagent model routing is deliberately NOT here: 0.5.0 hands it to the
 * third-party `dsh-subagent-models` plugin, which uses the supported
 * `agent/created` seam. This file only renders workflow facts.
 *
 * Three rules the whole file obeys:
 *
 *  1. **Only Workflow sessions.** Every component reads the durable
 *     `agent-preset/selected` event (or, for a command row, the `wf-` command
 *     name itself) and returns `null` otherwise. A session whose preset cannot
 *     be determined renders nothing rather than guessing.
 *  2. **The UI is not the source of truth.** Every fact shown is recomputed
 *     from the session's durable event window (`binding.eventSource`) or from
 *     the host snapshot route; nothing is accumulated in client memory. A
 *     reload, a resumed session or a second window shows the same thing.
 *  3. **Fail open, never loud.** A missing service, an unreadable event
 *     window, a route that 404s — each one removes one line of UI and nothing
 *     else. The tier chip in particular only *asks*: it sends `/wf-route`, it
 *     cannot make the model obey.
 *
 * The verification / mutation reading below mirrors `preset/guard/*` (the host
 * guard's own rules) so the UI and the guard cannot disagree about what counts
 * as evidence. It is a mirror, not an import: this file runs in the browser.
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
      dock: 'conversation.composer.dock',
      tier: 'conversation.input.left',
      turnTail: 'conversation.chat.turnTail',
      actions: 'conversation.chat.assistant-actions',
      commandView: 'conversation.chat.commandview',
    };


    /** Every command `preset/commands.mjs` registers, in its own order. */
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
    ];

    var TIERS = [
      { id: 'quick', label: '快速', hint: '目标明确、改动小、风险低' },
      { id: 'standard', label: '标准', hint: '多文件或可见行为变化' },
      { id: 'deep', label: '深入', hint: '需求含糊、高风险、结构变化' },
    ];

    var TIER_HONESTY = '只下发 /wf-route 指令，不能强制模型按该档位执行';

    /* Mirrors of `preset/guard/mutations.mjs` and `preset/guard/evidence.mjs`. */
    var MUTATION_TOOLS = ['write', 'edit', 'ops_replace', 'ops_write_file', 'ops_edit_file', 'ops_copy', 'ops_move', 'ops_remove'];
    var OFFICIAL_MUTATION_TOOLS = ['write', 'edit'];
    var CHECK_TOOLS = ['bash', 'pwsh', 'ops_bash'];
    var DOCUMENTATION_SUFFIXES = ['.md', '.mdx', '.txt', '.rst', '.adoc'];
    var APPLIED_EFFECTS = ['applied', 'partial'];
    var FAILURE_STATUSES = ['rejected', 'conflict', 'error', 'unknown'];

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

    /**
     * The durable events of one event window.
     *
     * The host hands `{ type: 'event', event }` and `{ type: 'transient', event }`
     * entries; a bare event object is tolerated so a fixture can be simple.
     */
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

    /** The preset the session runs, from the last `agent-preset/selected`. */
    function presetOf(events) {
      for (var i = events.length - 1; i >= 0; i -= 1) {
        var event = events[i];
        if (!event || event.type !== 'agent-preset/selected') continue;
        var preset = event.data && event.data.agentPreset;
        if (typeof preset === 'string' && preset !== '') return preset;
      }
      return null;
    }

    function isWorkflowSession(events) {
      return presetOf(events) === WORKFLOW_PRESET;
    }

    /**
     * Attribute every event to a turn.
     *
     * Mirrors `attributeTurns` in `preset/guard/events.mjs`: most events carry
     * `data.turn`, surface events inherit the turn that was open when they were
     * appended, and an event after `turn/end` belongs to the next turn.
     */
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
        } else if (typeof current === 'number' && closed) {
          current += 1;
          closed = false;
        }
        attributed.push({ event: event, turn: current });
      }
      return attributed;
    }

    /** The newest turn number in the window, or `null`. */
    function latestTurn(events) {
      var attributed = attributeTurns(events);
      var latest = null;
      for (var i = 0; i < attributed.length; i += 1) {
        var turn = attributed[i].turn;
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

    /** Every path-like value a tool call named (mirror of the guard's reader). */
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

    /** Correlate `tool/call` with `tool/result` (mirror of the guard's reader). */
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

    function opsOutcomeOf(outcome) {
      var meta = outcome.meta;
      var candidates = [
        meta ? meta.opsOutcome : undefined,
        meta && meta.presentationMeta ? meta.presentationMeta.opsOutcome : undefined,
        outcome.message && outcome.message.meta ? outcome.message.meta.opsOutcome : undefined,
      ];
      for (var i = 0; i < candidates.length; i += 1) {
        if (isRecord(candidates[i])) return candidates[i];
      }
      return null;
    }

    function opsShellOf(outcome) {
      var meta = outcome.meta;
      return meta && isRecord(meta.opsShell) ? meta.opsShell : null;
    }

    /** Mirror of `mutationFact`: did this call change files? */
    function mutationFact(outcome) {
      var name = outcome.name;
      if (MUTATION_TOOLS.indexOf(name) < 0) return null;
      var paths = pathsFromArguments(outcome.args);
      if (OFFICIAL_MUTATION_TOOLS.indexOf(name) >= 0) {
        var changed = outcome.isError !== true;
        return { tool: name, changed: changed, paths: paths, reason: changed ? 'official-success' : 'tool-error' };
      }
      var ops = opsOutcomeOf(outcome);
      if (ops === null) return { tool: name, changed: false, paths: paths, reason: 'missing-ops-outcome' };
      var status = typeof ops.status === 'string' ? ops.status : 'unknown';
      var effectState = ops.error && typeof ops.error.effectState === 'string' ? ops.error.effectState : undefined;
      if (ops.dryRun === true) return { tool: name, changed: false, paths: paths, reason: 'dry-run' };
      if (status === 'completed' || status === 'partial') return { tool: name, changed: true, paths: paths, reason: status };
      if (status === 'planned') return { tool: name, changed: false, paths: paths, reason: 'planned' };
      if (FAILURE_STATUSES.indexOf(status) >= 0) {
        var applied = effectState !== undefined && APPLIED_EFFECTS.indexOf(effectState) >= 0;
        return { tool: name, changed: applied, paths: paths, reason: applied ? 'failed-with-effects' : 'failed' };
      }
      return { tool: name, changed: false, paths: paths, reason: 'unrecognized-status' };
    }

    /** Mirror of `onlyDocumentation`. */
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

    /**
     * Mirror of `processFact`: did a real foreground process finish, and how.
     * `null` for anything that is not a shell call.
     */
    function shellFact(outcome) {
      if (CHECK_TOOLS.indexOf(outcome.name) < 0) return null;
      var command = commandOf(outcome);
      var shell = opsShellOf(outcome);
      var meta = isRecord(outcome.meta) ? outcome.meta : {};

      if (outcome.name === 'ops_bash') {
        if (shell === null) return { command: command, completed: false, exitCode: null, reason: 'missing-ops-shell-facts' };
        if (typeof shell.signal === 'string' && shell.signal !== '') {
          return { command: command, completed: false, exitCode: null, signal: shell.signal, reason: 'signal' };
        }
        var opsCode = integer(shell.exitCode);
        if (opsCode === undefined) return { command: command, completed: false, exitCode: null, reason: 'missing-ops-shell-facts' };
        return { command: command, completed: opsCode === 0, exitCode: opsCode, reason: opsCode === 0 ? 'ok' : 'non-zero-exit' };
      }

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
        // Official bash/pwsh report a marker only for a non-zero exit, so a
        // non-error result with no marker is a successful run (the guard's
        // `assumeOfficialShellSuccess`).
        return outcome.isError === true
          ? { command: command, completed: false, exitCode: null, reason: 'missing-exit-code' }
          : { command: command, completed: true, exitCode: 0, reason: 'assumed-ok' };
      }
      return { command: command, completed: code === 0, exitCode: code, reason: code === 0 ? 'ok' : 'non-zero-exit' };
    }

    /* Mirror of `classifyVerificationCommand`'s pattern tables. */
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

    /**
     * Is this command strong evidence?
     *
     * The host guard also honours project-configured strong commands from
     * `.agent/workflow/verify.json`; the client cannot read project files, so a
     * command that is strong only by configuration shows here as not strong.
     * That is a deliberate under-claim, never an over-claim.
     */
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

    /** How many guard steers the turn carries, and whether a human opened it. */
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

    /** Everything the UI says about one turn, recomputed from its events. */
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

    /** Guard steers since the last human message, read from events alone. */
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

    /** `command/run` payload fields, tolerating the shapes the host has used. */
    function commandFields(event) {
      var data = isRecord(event.data) ? event.data : {};
      var command = isRecord(data.command) ? data.command : {};
      var name = data.name !== undefined ? data.name : (command.name !== undefined ? command.name : data.commandName);
      var args = data.rawInput !== undefined ? data.rawInput : (command.rawInput !== undefined ? command.rawInput : data.args);
      return {
        name: typeof name === 'string' ? name : null,
        args: typeof args === 'string' ? args : '',
      };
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

    /**
     * The tier a `/wf-route` argument asks for.
     *
     * Looser than `matchTier` on purpose: the chip sends the bare label
     * (`/wf-route 深入`), which carries no 「档」 and no 「档位：」 to match.
     */
    function matchTierArgument(text) {
      var declared = matchTier(text);
      if (declared !== null) return declared;
      if (typeof text !== 'string') return null;
      for (var i = 0; i < TIERS.length; i += 1) {
        if (text.indexOf(TIERS[i].label) >= 0) return TIERS[i].id;
      }
      return null;
    }

    /**
     * The tier in force, best effort.
     *
     * An explicit `/wf-route <档位>` command is the user's own request and
     * wins; otherwise the model's most recent declaration in its own messages
     * is read. Nothing here is authoritative — the model may change tier
     * without saying so, which is why the chip only ever *asks*.
     */
    function tierOf(events) {
      for (var i = events.length - 1; i >= 0; i -= 1) {
        var event = events[i];
        if (!event || event.type !== 'command/run') continue;
        var fields = commandFields(event);
        if (fields.name !== 'wf-route') continue;
        var requested = matchTierArgument(fields.args);
        if (requested !== null) return { id: requested, source: 'command' };
      }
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

    /** The whole view model of one session, from events plus the host snapshot. */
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
      return {
        preset: preset,
        workflow: workflow,
        turn: turn,
        summary: turn === null ? null : summarizeTurn(events, turn),
        tier: tierOf(events),
        chain: chain,
        eventChain: eventChain(events),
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

    /**
     * The host's `sessions` service, or `null`.
     *
     * **This function must never throw.** Cordis installs a proxy getter for
     * every service name, and that getter throws
     * `cannot get property "<name>" without inject` when the name is not in the
     * *calling plugin's* `inject` — it does not answer `undefined`. A bare
     * `ctx.sessions` outside try/catch therefore escapes as an exception from
     * inside a React render, which is exactly how every one of these six
     * surfaces crashed in a real browser.
     *
     * `serviceOf` reads through `ctx.get(name)` (the documented inject-free
     * read) and keeps the property fallback inside try/catch, so an unexpected
     * host degrades to "no session service" — which every component already
     * renders as nothing.
     */
    function sessionsOf(ctx) {
      var service = serviceOf(ctx, 'sessions');
      return service === undefined ? null : service;
    }

    /**
     * Borrow (or retain) one session's binding.
     *
     * The Conversation normally already retains the session, so `binding(id)`
     * answers and nothing is retained. Only when it does not does this retain a
     * reference of its own, and the returned token releases it exactly once.
     */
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

    /**
     * One host snapshot request; every failure resolves to `null`.
     *
     * `telemetry: false` because none of the five surfaces shows the telemetry
     * summary, and the route would otherwise re-read every JSONL file on each
     * poll. The summary stays available to anything that asks for it.
     */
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
      if (typeof React.useSyncExternalStore === 'function') {
        return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
      }
      return getSnapshot();
    }

    function useHostSnapshot(sessionId, turnKey) {
      var state = React.useState(null);
      var value = state[0];
      var setValue = state[1];
      React.useEffect(function () {
        if (typeof sessionId !== 'string' || sessionId === '') return undefined;
        var cancelled = false;
        var load = function () {
          fetchSnapshot(sessionId).then(function (next) {
            if (!cancelled) setValue(next);
          });
        };
        load();
        var timer = setInterval(load, SNAPSHOT_POLL_MS);
        return function () {
          cancelled = true;
          clearInterval(timer);
        };
      }, [sessionId, turnKey]);
      return value;
    }

    /** Session binding plus its durable events, without the host snapshot. */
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

    /** Everything a component needs about one session, recomputed on change. */
    function useWorkflowSession(ctx, props) {
      var session = useSessionEvents(ctx, props);
      var turn = latestTurn(session.events);
      var snapshot = useHostSnapshot(session.sessionId, turn);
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

    /* ─────────────────────────── components ─────────────────────────── */

    function runCommand(binding, line) {
      try {
        var session = binding && binding.session;
        if (!session || typeof session.command !== 'function') return null;
        var result = session.command(line);
        if (result && typeof result.then === 'function') {
          result.then(function () {}, function () {});
        }
        return result;
      } catch (error) {
        return null;
      }
    }

    function canCommand(binding) {
      return !!(binding && binding.session && typeof binding.session.command === 'function');
    }

    /** `conversation.composer.dock` — the workflow status bar. */
    function DockStatus(ctx, props) {
      var state = useWorkflowSession(ctx, props);
      var view = state.view;
      if (!view.workflow) return null;

      var items = [];
      var tierText = view.tier === null
        ? '档位：未声明'
        : '档位：' + tierLabel(view.tier.id) + (view.tier.source === 'command' ? '（按 /wf-route 请求）' : '（模型自述）');
      items.push(h('span', { key: 'tier', className: 'omw-item', title: '从会话事件尽力解析；模型可能自行改档' }, tierText));

      var summary = view.summary;
      if (summary !== null) {
        items.push(h('span', { key: 'turn', className: 'omw-item' }, '第 ' + summary.turn + ' 轮'));
        items.push(h('span', {
          key: 'mutation',
          className: 'omw-item' + (summary.mutationCount > 0 ? ' omw-warn' : ''),
        }, summary.mutationCount > 0 ? '改动 ' + summary.mutationCount + ' 处' : '无改动'));

        var verified = summary.verified;
        items.push(h('span', {
          key: 'verify',
          className: 'omw-item ' + (verified === null ? 'omw-warn' : 'omw-ok'),
          title: verified === null ? '本轮没有成功的强验证命令' : '最后一次强验证：' + verified.command,
        }, verified === null
          ? '强验证：无'
          : '强验证：✓ 退出码 ' + String(verified.exitCode)));

        items.push(h('span', {
          key: 'steer',
          className: 'omw-item' + (summary.guardSteers > 0 ? ' omw-warn' : ''),
          title: '本轮被守卫打回的次数（来自 workflow-turn-guard 消息）',
        }, summary.guardSteers > 0 ? '守卫打回 ×' + summary.guardSteers : '守卫：未打回'));
      }

      if (view.chain !== null && view.chain.steers !== null) {
        items.push(h('span', {
          key: 'chain',
          className: 'omw-item' + (view.chain.capped ? ' omw-warn' : ''),
          title: '宿主守卫的 steer 链：两次人工消息之间的打回次数',
        }, 'steer 链 ' + String(view.chain.steers)
          + (view.chain.limit === null ? '' : '/' + String(view.chain.limit))
          + (view.chain.capped ? '（已封顶）' : '')));
      }

      if (canCommand(state.binding)) {
        items.push(h('button', {
          key: 'verify-button',
          type: 'button',
          className: 'omw-button',
          title: '执行 /wf-verify：让模型补一次真实验证',
          onClick: function () {
            runCommand(state.binding, '/wf-verify');
          },
        }, '补验证'));
      }

      return h('div', { className: 'omw-dock', 'data-omw': 'dock' }, items);
    }

    /** `conversation.input.left` — the tier chip. It asks; it never forces. */
    function TierChip(ctx, props) {
      var state = useWorkflowSession(ctx, props);
      if (!state.view.workflow) return null;
      if (!canCommand(state.binding)) return null;
      var active = state.view.tier === null ? null : state.view.tier.id;
      var buttons = [];
      for (var i = 0; i < TIERS.length; i += 1) {
        (function (tier) {
          buttons.push(h('button', {
            key: tier.id,
            type: 'button',
            className: 'omw-tier' + (active === tier.id ? ' omw-tier-on' : ''),
            'data-tier': tier.id,
            title: TIER_HONESTY + '（' + tier.hint + '）',
            onClick: function () {
              runCommand(state.binding, '/wf-route ' + tier.label);
            },
          }, tier.label));
        })(TIERS[i]);
      }
      return h('span', { className: 'omw-tier-chip', 'data-omw': 'tier', title: TIER_HONESTY }, buttons);
    }

    /** `conversation.chat.turnTail` — what this turn changed and proved. */
    function TurnEvidenceCard(ctx, props) {
      var state = useWorkflowSession(ctx, props);
      if (!state.view.workflow) return null;
      var owner = props && isRecord(props.turn) ? props.turn : null;
      var turn = owner !== null && typeof owner.turn === 'number' ? owner.turn : state.view.turn;
      if (turn === null || turn === undefined) return null;
      var summary = summarizeTurn(state.events, turn);
      if (!summary.hasEvents) return null;
      if (summary.mutationCount === 0 && summary.verified === null && summary.guardSteers === 0) return null;

      var rows = [];
      rows.push(h('div', { key: 'changed', className: 'omw-card-row' },
        summary.mutationCount === 0
          ? '本轮无文件改动'
          : '本轮改动 ' + summary.mutationCount + ' 处：' + clip(summary.mutatedFiles.join('、'), 160)
            + (summary.documentationOnly ? '（仅文档）' : '')));

      var verified = summary.verified;
      rows.push(h('div', { key: 'verified', className: 'omw-card-row' + (verified === null ? ' omw-warn' : ' omw-ok') },
        verified === null
          ? '没有成功的强验证命令'
          : '强验证：' + clip(String(verified.command), 120) + '（退出码 ' + String(verified.exitCode) + '）'));

      rows.push(h('div', { key: 'steer', className: 'omw-card-row' + (summary.guardSteers > 0 ? ' omw-warn' : '') },
        summary.guardSteers > 0 ? '守卫打回 ×' + summary.guardSteers : '守卫未打回'));

      return h('div', { className: 'omw-card', 'data-omw': 'turn-evidence', 'data-turn': String(turn) }, rows);
    }

    /**
     * `conversation.chat.commandview` — a readable `/wf-*` row.
     *
     * Keyed by command name, and the key itself is most of the workflow proof:
     * these commands only exist in sessions on this preset. The preset event is
     * still consulted when the window carries one — a session the events say
     * runs another preset must not get this row — but a window that does not
     * reach back to `agent-preset/selected` keeps rendering it, because the
     * command name already proves where it came from.
     */
    function CommandRow(ctx, props) {
      // Hooks first, guards second. `useSessionEvents` used to sit below the
      // `node` guards, so a row rendered once without a node called zero hooks
      // and a later render with one called several — React #310. The values the
      // guards need are computed from the props, not from the hook, so hoisting
      // it changes nothing else.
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

    /** `conversation.chat.assistant-actions` — 转为工单 / 交接. */
    function AssistantActions(ctx, props) {
      var state = useWorkflowSession(ctx, props);
      if (!state.view.workflow) return null;
      if (!canCommand(state.binding)) return null;
      return h('span', { className: 'omw-actions', 'data-omw': 'actions' }, [
        h('button', {
          key: 'tickets',
          type: 'button',
          className: 'omw-action',
          title: '执行 /wf-tickets：把当前结论拆成工单',
          onClick: function () {
            runCommand(state.binding, '/wf-tickets');
          },
        }, '转为工单'),
        h('button', {
          key: 'handoff',
          type: 'button',
          className: 'omw-action',
          title: '执行 /wf-handoff：写一份交接文档',
          onClick: function () {
            runCommand(state.binding, '/wf-handoff');
          },
        }, '交接'),
      ]);
    }

    /* ─────────────────────────── styles ─────────────────────────── */

    var CSS = [
      '.omw-dock{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12px;line-height:18px;',
      'color:var(--dsw-alias-label-secondary,#6b7280);padding:4px 8px;}',
      '.omw-item{padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-1,#f3f4f6);}',
      '.omw-item.omw-warn{color:var(--dsw-alias-state-warn-primary,#b45309);}',
      '.omw-item.omw-ok{color:var(--dsw-alias-state-success-primary,#15803d);}',
      '.omw-button,.omw-tier,.omw-action{font:inherit;font-size:12px;line-height:18px;padding:1px 8px;border-radius:999px;',
      'border:1px solid var(--dsw-alias-border-subtle,#d1d5db);background:transparent;color:inherit;cursor:pointer;}',
      '.omw-button:hover,.omw-tier:hover,.omw-action:hover{background:var(--dsw-alias-interactive-bg-hover,#e5e7eb);}',
      '.omw-tier-chip{display:inline-flex;gap:4px;align-items:center;}',
      '.omw-tier.omw-tier-on{border-color:var(--dsw-alias-label-primary,#111827);font-weight:600;}',
      '.omw-card{display:flex;flex-direction:column;gap:2px;font-size:12px;line-height:18px;padding:6px 8px;',
      'border-radius:8px;background:var(--dsw-alias-bg-layer-1,#f3f4f6);color:var(--dsw-alias-label-secondary,#6b7280);}',
      '.omw-card-row.omw-warn{color:var(--dsw-alias-state-warn-primary,#b45309);}',
      '.omw-card-row.omw-ok{color:var(--dsw-alias-state-success-primary,#15803d);}',
      '.omw-command{display:flex;flex-direction:column;gap:2px;font-size:12px;line-height:18px;padding:6px 8px;',
      'border-radius:8px;border:1px solid var(--dsw-alias-border-subtle,#d1d5db);}',
      '.omw-command-head{display:flex;gap:6px;align-items:center;}',
      '.omw-command-name{font-family:var(--dsw-alias-font-mono,monospace);}',
      '.omw-command-args{color:var(--dsw-alias-label-secondary,#6b7280);}',
      '.omw-command-status{margin-left:auto;color:var(--dsw-alias-label-secondary,#6b7280);}',
      '.omw-command-error .omw-command-status{color:var(--dsw-alias-state-error-primary,#b91c1c);}',
      '.omw-command-text{white-space:pre-wrap;color:var(--dsw-alias-label-secondary,#6b7280);}',
      '.omw-actions{display:inline-flex;gap:6px;align-items:center;}',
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

    /* ─────────────────────────── plugin wiring ─────────────────────────── */

    /**
     * Read a service off the host context without ever throwing.
     *
     * Every `ctx.<service>` read in this file goes through here. Cordis turns
     * an un-declared service name into a *throwing* getter, so a bare property
     * read is not a lookup — it is an exception waiting for the first render
     * that touches it. `ctx.get(name)` is the documented inject-free read; the
     * property access stays as a fallback for hosts/test doubles whose context
     * is a plain object with no `get`.
     */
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

    /**
     * Register one slot entry.
     *
     * `slots` and `sessions` are both declared in `inject` (see the bottom of
     * this file): `slots` is what this plugin registers into, and `sessions` is
     * what every surface reads a binding from. Declaring `sessions` is what
     * makes `ctx.sessions` a value instead of a throwing getter.
     *
     * The read below is defensive anyway — a host (or a future Cordis) that
     * withholds the service must cost us one missing control, never a crashed
     * slot entry.
     */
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
      registerEntry(ctx, SLOTS.dock, {
        name: SLOTS.dock,
        id: 'oh-my-workflow.dock',
        order: 100,
        label: 'Workflow 状态',
      }, DockStatus);
      registerEntry(ctx, SLOTS.tier, {
        name: SLOTS.tier,
        id: 'oh-my-workflow.tier',
        order: 100,
        label: 'Workflow 档位',
      }, TierChip);
      registerEntry(ctx, SLOTS.turnTail, {
        name: SLOTS.turnTail,
        id: 'oh-my-workflow.turn-evidence',
        order: 100,
        label: 'Workflow 本轮证据',
      }, TurnEvidenceCard);
      registerEntry(ctx, SLOTS.actions, {
        name: SLOTS.actions,
        id: 'oh-my-workflow.actions',
        order: 100,
        label: 'Workflow 动作',
      }, AssistantActions);
      for (var i = 0; i < COMMAND_NAMES.length; i += 1) {
        registerEntry(ctx, SLOTS.commandView, {
          name: SLOTS.commandView,
          key: COMMAND_NAMES[i],
        }, CommandRow);
      }
    }

    exports.name = PLUGIN_NAME;
    /**
     * Client service names this plugin's `ctx` may read.
     *
     * These are **service names**, not package names — `package.json`'s
     * `dsh.client.inject` is the package-edge list (load order), and it is a
     * different thing. Both are required, for different reasons.
     *
     * `sessions` is not optional decoration: without it Cordis' service getter
     * throws `cannot get property "sessions" without inject` on the first
     * render that touches it, which took out all six surfaces at once. The
     * evidence for the exact name: every shipped client plugin that reads a
     * session declares exactly `sessions` — the host's own
     * `@deepseek-ai/dsh-client-ui-chat` (`[slots, sessions, uiWorkspace, …]`),
     * `@deepseek-ai/dsh-client-ui-session` (`[sessions, slots, remote,
     * remoteAccess]`), `@deepseek-ai/dsh-client-ui-model-selection`
     * (`[commandUi, locale, sessions, slots, remote, remote.session]`), and the
     * installed third-party `dsh-codex-effort-slider`
     * (`[slots, sessions, modelDirectories, remote, remote.session]`). The
     * provider is the session controller, which registers itself with
     * `ctx.reflect.provide('sessions', …)`.
     *
     * Deliberately **not** declared: `remote` / `remote.session` (we never call
     * the RPC surface — the panel talks to our own `connection.fetch` route),
     * `locale` (our copy is Chinese-only on purpose) and `theme`. Every extra
     * required service is a way for the fiber to sit PENDING and lose the
     * slots as well.
     */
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
      TIER_HONESTY: TIER_HONESTY,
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
      tierOf: tierOf,
      matchTier: matchTier,
      matchTierArgument: matchTierArgument,
      tierLabel: tierLabel,
      deriveView: deriveView,
      serviceOf: serviceOf,
      sessionsOf: sessionsOf,
      createSessionAccess: createSessionAccess,
      windowOf: windowOf,
      fetchSnapshot: fetchSnapshot,
      installStyles: installStyles,
      runCommand: runCommand,
      DockStatus: DockStatus,
      TierChip: TierChip,
      TurnEvidenceCard: TurnEvidenceCard,
      CommandRow: CommandRow,
      AssistantActions: AssistantActions,
    };

    return module.exports;
  },
});
