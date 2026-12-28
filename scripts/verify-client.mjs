#!/usr/bin/env node
/**
 * Static check of the client half.
 *
 * There is no build step and no browser in this repository's gates, so this
 * script is what stands between "the file exists" and "the host will actually
 * load it". It checks the four things the host's client module system depends
 * on, and the one thing this package promises about how the client was made:
 *
 *  1. the artifact is a `window.__ModuleLoader__.load({ id, factory })` bundle
 *     whose every side effect is inside the factory closure;
 *  2. `exports['./client']` resolves to a real file that `files` actually ships;
 *  3. `dsh.client` declares `platform: 'web'` and package-name `inject` edges;
 *  4. the factory only requires modules the host's client runtime provides;
 *  5. no build-chain dependency crept in (esbuild / tsdown / react / vitest …).
 *
 * It reads files; it never executes the bundle and never touches the network.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

const failures = []
const fail = (message, hint) => failures.push(hint ? `${message}\n    → ${hint}` : message)

/**
 * Blank out comments and string-literal CONTENT, keeping quotes, newlines and
 * every line's indentation and length.
 *
 * The hook-order gate below scans lines for `use…(` and `return`; without this a
 * message such as `'React.useState('` inside a string, a `//` inside a regex, or
 * a `return` inside a comment would be read as code. Newlines are preserved so
 * every reported line number is the real one in the artifact.
 *
 * @param source - the raw file text.
 * @returns the same length, with comment and literal bodies replaced by spaces.
 */
function maskStrings(source) {
  const out = Array.from(source)
  let index = 0
  const blank = at => {
    if (out[at] !== '\n' && out[at] !== '\r') out[at] = ' '
  }
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') {
        blank(index)
        index += 1
      }
      continue
    }
    if (char === '/' && next === '*') {
      blank(index)
      blank(index + 1)
      index += 2
      while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) {
        blank(index)
        index += 1
      }
      blank(index)
      blank(index + 1)
      index += 2
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      const quote = char
      index += 1
      while (index < source.length) {
        if (source[index] === '\\') {
          blank(index)
          blank(index + 1)
          index += 2
          continue
        }
        if (source[index] === quote) {
          index += 1
          break
        }
        blank(index)
        index += 1
      }
      continue
    }
    index += 1
  }
  return out.join('')
}

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

// ---- 1. exports['./client'] + files whitelist -------------------------------

const clientExport = pkg.exports?.['./client']
let clientRel = null
if (typeof clientExport === 'string') {
  clientRel = clientExport
} else if (clientExport !== null && typeof clientExport === 'object' && typeof clientExport.default === 'string') {
  clientRel = clientExport.default
} else {
  fail('package.json 的 exports["./client"] 缺失或不是字符串', '宿主靠它找到客户端产物；没有它 dsh.client 声明会直接报错')
}

const whitelist = Array.isArray(pkg.files) ? pkg.files : []
let clientPath = null
if (clientRel !== null) {
  const normalized = clientRel.replace(/^\.\//, '')
  clientPath = join(ROOT, normalized)
  if (!existsSync(clientPath) || !statSync(clientPath).isFile()) {
    fail(`exports["./client"] 指向的文件不存在：${normalized}`)
  } else {
    // `files` entries are either the file itself or a directory that contains it.
    const covered = whitelist.some(entry => {
      const clean = String(entry).replace(/^\.\//, '').replace(/\/+$/, '')
      if (clean === '') return false
      const rel = relative(join(ROOT, clean), clientPath)
      return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && rel !== '')
    })
    if (!covered) {
      fail(`exports["./client"] 指向的 ${normalized} 不在 files 白名单里`, 'npm pack 不会带它，装完宿主就找不到客户端产物')
    }
  }
}

// ---- 2. dsh.client declaration ---------------------------------------------

const clientDecl = pkg.dsh?.client
if (clientDecl === null || typeof clientDecl !== 'object') {
  fail('package.json 缺少 dsh.client 声明', '没有它宿主不会把这个包扫进 window.__DSH_BOOT__')
} else {
  if (clientDecl.platform !== 'web') {
    fail(`dsh.client.platform 应为 "web"，实际 ${JSON.stringify(clientDecl.platform)}`)
  }
  if (!Array.isArray(clientDecl.inject)) {
    fail('dsh.client.inject 必须是字符串数组', '它是**包依赖**（决定工厂到达顺序），不是插件自己的服务名数组')
  } else if (clientDecl.inject.some(entry => typeof entry !== 'string' || entry.trim() === '')) {
    fail('dsh.client.inject 含有空串或非字符串项')
  } else if (clientDecl.inject.includes(pkg.name)) {
    fail('dsh.client.inject 不能包含自己', '宿主会把它判成自引用模块图并抛错')
  }
  if (clientDecl.external !== undefined
    && (!Array.isArray(clientDecl.external) || clientDecl.external.some(entry => typeof entry !== 'string'))) {
    fail('dsh.client.external 声明了但不是字符串数组')
  }
  if (clientDecl.immediately !== undefined && typeof clientDecl.immediately !== 'boolean') {
    fail('dsh.client.immediately 声明了但不是布尔值')
  }
}

// ---- 3. bundle shape -------------------------------------------------------

if (clientPath !== null && existsSync(clientPath)) {
  const source = readFileSync(clientPath, 'utf8')
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')

  const loadAt = code.indexOf('window.__ModuleLoader__.load(')
  if (loadAt < 0) {
    fail('客户端产物没有调用 window.__ModuleLoader__.load(...)', '宿主只认这个包装形状')
  } else {
    // Everything before the registration must be comments only: a module body
    // side effect at script execution time is exactly what the lazy-CJS model
    // forbids (CSS injection included).
    const before = code.slice(0, loadAt).trim()
    if (before !== '') {
      fail('window.__ModuleLoader__.load 之前还有可执行语句', `模块体副作用必须都在 factory 闭包里；发现：${before.slice(0, 60)}`)
    }
  }

  if (!/id:\s*['"]dsh-oh-my-workflow['"]/.test(code)) {
    fail('客户端产物的注册 id 不是包名 dsh-oh-my-workflow', '宿主按包名索引模块表，id 必须与包名一致')
  }
  if (!/factory:\s*function\s*\(\s*require\s*\)/.test(code)) {
    fail('客户端产物没有 factory: function (require) 形状')
  }
  if (!/return\s+module\.exports/.test(code)) {
    fail('客户端产物的 factory 没有 return module.exports', 'factory-form CJS 不能交付部分导出')
  }
  if (!/exports\.apply\s*=/.test(code) || !/exports\.inject\s*=/.test(code) || !/exports\.name\s*=/.test(code)) {
    fail('客户端产物没有导出 name / inject / apply')
  }

  // `exports.inject` is the **client service name** list, and it is not the same
  // thing as `package.json`'s `dsh.client.inject` (which is package edges).
  // Cordis' service getter *throws* `cannot get property "<name>" without
  // inject` for a name the calling plugin did not declare, so a missing entry
  // is not a degraded read — it is a crash inside the first render that touches
  // it. Both services this plugin actually reads must be declared.
  const injectMatch = /exports\.inject\s*=\s*(\[[^\]]*\])/.exec(code)
  if (injectMatch === null) {
    fail('exports.inject 不是数组字面量', '宿主按它决定 ctx.<service> 可访问；静态校验无法核验就不能保证不崩')
  } else {
    let declared = null
    try {
      declared = JSON.parse(injectMatch[1].replace(/'/g, '"'))
    } catch {
      fail(`exports.inject 无法解析：${injectMatch[1]}`, '必须是纯字符串字面量数组')
    }
    if (Array.isArray(declared)) {
      for (const name of ['slots', 'sessions']) {
        if (!declared.includes(name)) {
          fail(`exports.inject 缺少客户端服务名 "${name}"`,
            'Cordis 对未声明的服务名抛 `cannot get property ... without inject`，会在渲染里炸掉控件')
        }
      }
      const strays = declared.filter(name => typeof name !== 'string')
      if (strays.length > 0) fail('exports.inject 含有非字符串项')
    }
  }

  // No bare `ctx.<service>` reads: the whole bug class is a property read that
  // the Cordis proxy turns into a throw. `ctx.get(name)` is the inject-free
  // read; `serviceOf` is the only place allowed to touch the property form, and
  // it does so through a bracket key (`ctx[name]`) inside try/catch.
  const bareCtxReads = [...code.matchAll(/\bctx\.([A-Za-z_$][\w$]*)/g)]
    .map(match => match[1])
    .filter(name => !['get', 'reflect', 'fiber', 'on', 'once', 'effect', 'inject', 'plugin', 'emit', 'parallel', 'serial', 'bail', 'waterfall', 'logger', 'runtime'].includes(name))
  if (bareCtxReads.length > 0) {
    fail(`客户端产物里有裸 ctx.${bareCtxReads[0]} 直接读取（共 ${bareCtxReads.length} 处：${[...new Set(bareCtxReads)].join(', ')}）`,
      '服务访问一律走 serviceOf(ctx, name)；Cordis 对未声明服务抛错，裸读会崩掉控件')
  }

  const moduleStatements = code.match(/^[ \t]*(?:import|export)\s[^\n]*$/gm)
  if (moduleStatements !== null) {
    fail('客户端产物里有 import/export 语句', `它是宿主直接当脚本执行的产物，不是 ES 模块：${moduleStatements[0].trim().slice(0, 60)}`)
  }
  if (/\bimport\s*\(/.test(code)) {
    fail('客户端产物里有动态 import()', '宿主运行时只提供同步 require')
  }

  // The factory may only require what the host's client runtime provides.
  //
  // That is the host frontend's **platform seed table** — the `staticModules`
  // object the shell hands to `ClientModuleSystem` at boot. Anything in it is
  // answered by `makeRequire` before the module graph is consulted at all
  // (`dsh-client-modules/lib/client.js`:
  // `if(this.seed.has(spec))return this.seed.get(spec)`), so a seed word is not
  // a dependency edge — it is a guarantee.
  //
  // The table is built in `@deepseek-ai/dsh-web-frontend` (dist/assets/
  // index-*.js, `staticModules: qJ()`), and its keys are exactly:
  //
  //   react, react/jsx-runtime, react-dom, react-dom/client,
  //   @deepseek-ai/cordis, zod, @tanstack/react-virtual,
  //   @deepseek-ai/dsh-client-store, @deepseek-ai/dsh-client-ui-slots,
  //   @deepseek-ai/dsh-client-ui-primitives, @deepseek-ai/dsh-client-ui-dockkit
  //
  // 0.5.0 removed the subagent panel, which was the only thing that needed the
  // host's component kit and `createPortal`. The remaining surfaces are plain
  // elements, so the whitelist is narrowed to the one specifier this file
  // actually requires: a wider allowlist would let a future `react-dom` /
  // primitives import slip back in without the evidence that justified it.
  //
  // This list stays a closed whitelist: a NEW specifier still fails until
  // someone adds it here with the same kind of evidence.
  const allowed = new Set([
    'react',
  ])

  const requires = [...code.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map(match => match[1])
  for (const specifier of requires) {
    if (!allowed.has(specifier)) {
      fail(`客户端产物 require 了宿主客户端运行时不提供的模块：${specifier}`, `只允许 ${[...allowed].join(' / ')}`)
    }
  }
  if (!requires.includes('react')) {
    fail('客户端产物没有 require("react")', '它用 React.createElement 渲染，必须从宿主运行时取 React')
  }

  // Unified panel seats and every command key must be declared; the old
  // scattered button registrations must stay gone.
  const requiredStrings = [
    'conversation.input.left',
    'shell.overlay',
    'conversation.chat.commandview',
    'oh-my-workflow.panel-trigger',
    'oh-my-workflow.panel',
    'wf-spec',
    'wf-tickets',
    'wf-implement',
    'wf-implement-spec',
    'wf-architecture',
    'wf-route',
    'wf-tier',
    'wf-init',
    'wf-verify',
    'wf-review',
    'wf-handoff',
    'wf-status',
    'wf-stop',
  ]
  for (const value of requiredStrings) {
    if (!code.includes(value)) fail(`客户端产物里找不到 ${value}`)
  }
  const forbiddenIds = [
    'oh-my-workflow.dock',
    'oh-my-workflow.tier',
    'oh-my-workflow.turn-evidence',
    'oh-my-workflow.actions',
    'TIER_HONESTY',
    '不能强制',
    'ops_bash',
    'opsOutcome',
  ]
  for (const value of forbiddenIds) {
    if (code.includes(value)) fail(`客户端产物仍包含已移除的注册或 OPS 内容：${value}`)
  }
  if (!/\.omw-panel\{[^}]*pointer-events:auto/.test(code)) {
    fail('shell.overlay 是 click-through 容器，.omw-panel CSS 必须显式声明 pointer-events:auto', '否则面板渲染出来也点不到按钮')
  }

  // ---- 3b. React hook order: no early return before a later hook ------------
  //
  // React identifies hooks by CALL ORDER, not by name. A component that returns
  // early on one render and continues past that point on the next therefore
  // calls a different NUMBER of hooks, and React aborts with
  // `Minified React error #310` ("Rendered more hooks than during the previous
  // render"). The host's `SlotErrorBoundary` catches it and drops the whole slot
  // entry — so the symptom is not a broken widget, it is a MISSING one.
  //
  // That is exactly how 0.5.0 shipped it once (in a panel that has since been
  // removed): the component called `useWorkflowSession(...)`, returned `null`
  // when the session's preset was not readable yet, and continued into five
  // `useState`s + `useCallback` + two `useEffect`s on the next render.
  // `CommandRow` called its hook after two guards — that one is still here and
  // is why the rule is enforced mechanically rather than by review.
  //
  // The rule this gate enforces, per function:
  //
  //   once a function has called a hook, every `return` in that function's own
  //   body must come AFTER the last hook call.
  //
  // Hooks inside nested callbacks (`React.useEffect(function () { … })`) belong
  // to a different component and are ignored; only statements at the function's
  // own body indentation count. The file is hand-written ES5 with two-space
  // indentation and one statement per line, which is what makes this readable
  // without a parser.
  const hookCallPattern = /(?:^|[\s=(,])(?:(?:React\.)?use[A-Z][A-Za-z0-9]*\s*\()/
  const maskedSource = maskStrings(source)
  const maskedLines = maskedSource.split('\n')
  const rawLines = source.split('\n')
  const functionHeads = []
  for (let index = 0; index < maskedLines.length; index += 1) {
    const head = /^(\s*)function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(maskedLines[index])
    if (head !== null) functionHeads.push({ line: index, indent: head[1].length, name: head[2] })
  }
  for (const head of functionHeads) {
    // The body ends at the first following line that closes the function: a
    // `}` at the same indentation as the `function` keyword.
    let end = maskedLines.length - 1
    for (let index = head.line + 1; index < maskedLines.length; index += 1) {
      if (new RegExp(`^\\s{${head.indent}}\\}\\s*$`).test(maskedLines[index])) {
        end = index
        break
      }
    }
    const bodyIndent = head.indent + 2
    const atBody = line => new RegExp(`^\\s{${bodyIndent}}\\S`).test(line)
    const deeper = line => new RegExp(`^\\s{${bodyIndent + 2}}\\S`).test(line)

    const hookLines = []
    const returnLines = []
    for (let index = head.line + 1; index < end; index += 1) {
      const line = maskedLines[index]
      if (!atBody(line)) continue
      if (hookCallPattern.test(line)) hookLines.push(index)
      // A single-line `if (…) return …;` at body indentation.
      if (/^\s*if\s*\(.*\)\s*return\b/.test(line)) {
        returnLines.push(index)
        continue
      }
      // A bare `return …;` at body indentation.
      if (/^\s*return\b/.test(line)) {
        returnLines.push(index)
        continue
      }
      // A block-bodied `if (…) { … }` at body indentation: a `return` at its
      // own first level is still an early return of this function.
      if (/^\s*if\s*\(.*\)\s*\{\s*$/.test(line)) {
        for (let inner = index + 1; inner < end; inner += 1) {
          if (new RegExp(`^\\s{${bodyIndent}}\\}\\s*$`).test(maskedLines[inner])) break
          if (/^\s*return\b/.test(maskedLines[inner]) && deeper(maskedLines[inner])) {
            returnLines.push(inner)
            break
          }
        }
      }
    }
    if (hookLines.length === 0) continue
    const lastHook = Math.max(...hookLines)
    // ANY conditional return above the last hook can skip hooks — whether it
    // sits between two hooks or above all of them (`CommandRow`'s shape:
    // guards first, one hook after). In both cases one render calls fewer hooks
    // than the other. Only returns at or below the last hook are safe, because
    // by then every hook has run.
    const offenders = returnLines.filter(line => line < lastHook)
    if (offenders.length > 0) {
      const detail = offenders
        .map(line => `第 ${line + 1} 行：${rawLines[line].trim().slice(0, 80)}`)
        .join('；')
      fail(
        `${head.name} 在最后一个 hook 之前条件 return（React #310 的触发条件）：${detail}`,
        `${head.name} 的 hook 在第 ${hookLines.map(line => line + 1).join('、')} 行；`
        + '所有 hook 必须在任何条件 return 之前调用，否则两次渲染的 hook 数量不同 → React 抛 #310，'
        + '宿主 SlotErrorBoundary 随即把整个 slot 条目丢掉（症状是控件「消失」，不是渲染成空）',
      )
    }
  }
}

// ---- 4. no build chain -----------------------------------------------------

const buildDeps = [
  'esbuild',
  'tsdown',
  'rollup',
  'vite',
  'vitest',
  'jest',
  'jsdom',
  'typescript',
  'react',
  'react-dom',
  '@types/react',
  '@types/react-dom',
  '@testing-library/react',
]
const declared = {
  ...(pkg.dependencies ?? {}),
  ...(pkg.devDependencies ?? {}),
  ...(pkg.peerDependencies ?? {}),
}
for (const name of buildDeps) {
  if (Object.hasOwn(declared, name)) {
    fail(`package.json 声明了构建链依赖 ${name}`, '本阶段刻意不引入构建链：客户端是手写单文件产物')
  }
}
for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
  if (typeof script !== 'string') continue
  if (/\b(esbuild|tsdown|rollup|vite|vitest|tsc)\b/.test(script)) {
    fail(`scripts.${name} 引用了构建工具：${script}`)
  }
}

if (failures.length > 0) {
  console.log(`\n❌ 客户端静态校验失败 ${failures.length} 项：`)
  for (const failure of failures) console.log(`   - ${failure}`)
  process.exit(1)
}

console.log(`\n✅ 客户端静态校验通过：wrapper 形状正确、exports["./client"] 与 files 一致、dsh.client 合法、无构建链依赖（${clientRel}）`)
