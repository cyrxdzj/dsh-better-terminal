/**
 * LLM terminal configuration for dsh-better-terminal.
 *
 * The sidebar terminal and the AI agent's own shell are two different things:
 * the sidebar drives the terminal controller's PTYs, while the `pwsh` tool runs
 * commands through `ctx.shell` (normally `@deepseek-ai/dsh-pwsh-sandbox` over
 * `@deepseek-ai/dsh-pwsh-local`) and `ctx.subprocess`. This module configures
 * only that second environment:
 *
 * - `llmTerminalCommand` replaces `shell.program.executable` while keeping the
 *   `pwsh` dialect and the executor's `-NoLogo -NoProfile -NonInteractive
 *   -Command` invocation. The sandbox path keeps working because
 *   `dsh-pwsh-sandbox.confine()` builds its argv through `this.argv()`.
 * - `llmTerminalEncoding` selects the PowerShell output encoding and, for
 *   GBK/GB18030, true byte-level decoding of collected stdout/stderr:
 *   `shell.resolve()` stamps an internal encoding marker into the spec
 *   environment, `shell.argv()` rewrites the PowerShell encoding preamble, and
 *   a `ctx.subprocess.spawn()` wrapper reads the marker, removes it before the
 *   child is launched, and decodes the collected readers from `snapshot()`
 *   bytes with `TextDecoder`. Incomplete multibyte tails are held back until
 *   the next read and flushed once `handle.done` settles.
 * - UTF-8 keeps DSH's native UTF-8 decoding path and only adds Python stdio
 *   defaults (`PYTHONIOENCODING=utf-8`, `PYTHONUTF8=1`) so native Python
 *   processes emit UTF-8 too.
 *
 * The module imports nothing and reads the configuration through a callback on
 * every command, so a save in Settings takes effect on the next command and no
 * stale value is cached. Every own property installed on the shell and
 * subprocess instances is recorded and restored on dispose; services that
 * mount later are handled by the caller through `ctx.inject(['shell',
 * 'subprocess'], …)`.
 *
 * Scope is deliberately the PowerShell family. `@deepseek-ai/dsh-bash-local`
 * reports `{ dialect: 'bash' }`; when the mounted shell is not a `pwsh`
 * dialect, installation is a safe no-op so a bash executor is never disturbed.
 */

/**
 * Internal environment marker carrying the chosen encoding from `shell.resolve`
 * to the `subprocess.spawn` wrapper. It is removed from the environment handed
 * to the real provider, so the child process never sees it.
 */
export const ENCODING_MARKER = 'DSH_BETTER_TERMINAL_LLM_ENCODING'

/** Supported output encodings, in settings order. */
export const LLM_TERMINAL_ENCODINGS = ['utf-8', 'gbk', 'gb18030']

/**
 * The UTF-8 output preamble DSH's own pwsh executor prepends to `-Command`.
 * Kept verbatim so UTF-8 commands stay byte-for-byte identical to the shipped
 * behaviour.
 */
export const UTF8_PREAMBLE =
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); '

/**
 * Encoding-specific PowerShell preambles. GBK is Windows code page 936 and
 * GB18030 is 54936; both are understood by Windows PowerShell 5.1 and by
 * PowerShell 7 (which registers the code-pages provider at startup).
 */
const PREAMBLES = {
  'utf-8': UTF8_PREAMBLE,
  gbk: '[Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding(936); $OutputEncoding = [System.Text.Encoding]::GetEncoding(936); ',
  gb18030: '[Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding(54936); $OutputEncoding = [System.Text.Encoding]::GetEncoding(54936); ',
}

/** Python stdio encoding matching each output encoding. */
const PYTHON_ENCODING = {
  'utf-8': 'utf-8',
  gbk: 'gbk',
  gb18030: 'gb18030',
}

/**
 * Matches the encoding-setting statement prefix DSH prepends to `-Command`.
 * Only the two encoding assignments are matched; the command that follows is
 * preserved verbatim.
 */
const PREAMBLE_PREFIX = /^(?:\[Console\]::OutputEncoding\s*=\s*[^;]+;\s*\$OutputEncoding\s*=\s*[^;]+;\s*)/u

/** Cordis' symbol that exposes the raw target of a traceable service proxy. */
const SERVICE_ORIGINAL = Symbol.for('cordis.original')

/** Marker recording the live installation on a patched instance. */
const INSTALL_MARK = Symbol.for('dsh-better-terminal/llm-terminal-patch')

/**
 * Normalize an encoding name to one of {@link LLM_TERMINAL_ENCODINGS}.
 * @param value - candidate value from configuration or the internal marker.
 * @returns the canonical encoding id, falling back to `utf-8`.
 */
export function normalizeLlmEncoding(value) {
  if (typeof value !== 'string') return 'utf-8'
  const id = value.trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(PREAMBLES, id) ? id : 'utf-8'
}

/**
 * Unwrap a Cordis traceable service proxy so own-property patches land on the
 * real service instance. A plain object (tests, alternative compositions) is
 * returned unchanged.
 * @param value - service value read from the context.
 * @returns the raw service instance.
 */
function unwrapService(value) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value
  try {
    const original = Reflect.get(value, SERVICE_ORIGINAL)
    if (original !== null && original !== undefined && original !== value) return original
  } catch {
    // A proxy without the marker is already usable as-is.
  }
  return value
}

/**
 * Read one service from a context without requiring the inject declaration.
 * @param services - context-like object supplied to the installer.
 * @param name - service name.
 * @returns the service value, or undefined when it is not mounted.
 */
function readService(services, name) {
  let value
  try {
    if (services !== null && typeof services === 'object' && typeof services.get === 'function') {
      value = services.get(name)
    }
  } catch {
    // Fall through to the property lookup.
  }
  if (value !== undefined) return value
  try {
    return services?.[name]
  } catch {
    return undefined
  }
}

/**
 * Read the LLM terminal fields from the live configuration value.
 * @param readConfig - callback returning the normalized configuration.
 * @returns the terminal location and output encoding.
 */
function readLlmConfig(readConfig) {
  let value
  try {
    value = typeof readConfig === 'function' ? readConfig() : undefined
  } catch {
    value = undefined
  }
  const source = value !== null && typeof value === 'object' ? value : {}
  return {
    command: typeof source.llmTerminalCommand === 'string' ? source.llmTerminalCommand.trim() : '',
    encoding: normalizeLlmEncoding(source.llmTerminalEncoding),
  }
}

/**
 * Find a property descriptor on an object or its prototype chain.
 * @param target - object to inspect.
 * @param key - property name.
 * @returns the first descriptor found.
 */
function findDescriptor(target, key) {
  let current = target
  while (current !== null && current !== undefined) {
    const descriptor = Reflect.getOwnPropertyDescriptor(current, key)
    if (descriptor !== undefined) return descriptor
    current = Object.getPrototypeOf(current)
  }
  return undefined
}

/**
 * Install one own method override on an instance and return its restorer.
 * @param target - instance that receives the own property.
 * @param key - method name.
 * @param create - receives the original function and returns the replacement.
 * @returns a restorer, or undefined when the method is absent or unpatchable.
 */
function overrideMethod(target, key, create) {
  let original
  try {
    original = target[key]
  } catch {
    return undefined
  }
  if (typeof original !== 'function') return undefined
  const own = Reflect.getOwnPropertyDescriptor(target, key)
  const wrapper = create(original)
  if (typeof wrapper !== 'function') return undefined
  try {
    Object.defineProperty(target, key, {
      value: wrapper,
      configurable: true,
      writable: true,
      enumerable: own?.enumerable ?? false,
    })
  } catch {
    return undefined
  }
  return () => {
    const current = Reflect.getOwnPropertyDescriptor(target, key)
    if (current === undefined || current.value !== wrapper) return
    try {
      if (own !== undefined) Object.defineProperty(target, key, own)
      else Reflect.deleteProperty(target, key)
    } catch {
      // The instance is no longer writable; nothing more can be restored.
    }
  }
}

/**
 * Read an environment key with Windows' case-insensitive semantics.
 * @param env - environment map.
 * @param name - key to look for.
 * @returns the actual key spelling, or undefined.
 */
function environmentKey(env, name) {
  if (env === null || typeof env !== 'object') return undefined
  const wanted = name.toUpperCase()
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === wanted) return key
  }
  return undefined
}

/**
 * Replace a PowerShell encoding preamble with the one for `encoding`.
 * UTF-8 returns the text untouched so DSH's native implementation stays exact.
 * @param text - command argument produced by the original `argv()`.
 * @param encoding - canonical encoding id.
 * @returns the command argument with the matching preamble.
 */
function replacePreamble(text, encoding) {
  if (encoding === 'utf-8') return text
  const preamble = PREAMBLES[encoding]
  if (PREAMBLE_PREFIX.test(text)) return text.replace(PREAMBLE_PREFIX, preamble)
  // A future DSH may drop the preamble: prepend ours so the encoding still
  // matches the decoder. (UTF-8 never reaches this branch.)
  return preamble + text
}

/**
 * Rewrite the encoding preamble inside one pwsh argv.
 * @param argv - argv produced by the original `argv()`.
 * @param encoding - canonical encoding id.
 * @returns a new argv; the executable, flags and command are preserved.
 */
function rewriteArgv(argv, encoding) {
  const clone = [...argv]
  let commandIndex = -1
  for (let index = 0; index < clone.length; index += 1) {
    const item = clone[index]
    if (typeof item !== 'string') continue
    const lower = item.toLowerCase()
    if (lower === '-command' || lower === '-c') {
      commandIndex = index + 1
      break
    }
  }
  if (commandIndex < 0) {
    // Fallback for a composition whose flag spelling differs: rewrite the
    // argument that actually carries the encoding preamble.
    for (let index = 0; index < clone.length; index += 1) {
      if (typeof clone[index] === 'string' && PREAMBLE_PREFIX.test(clone[index])) {
        commandIndex = index
        break
      }
    }
  }
  if (commandIndex < 0 || commandIndex >= clone.length || typeof clone[commandIndex] !== 'string') return clone
  clone[commandIndex] = replacePreamble(clone[commandIndex], encoding)
  return clone
}

/**
 * Build the environment for one resolved shell spec: the internal encoding
 * marker plus Python stdio defaults, without overriding anything the caller
 * set explicitly.
 * @param spec - spec produced by the original `resolve()`.
 * @param encoding - canonical encoding id for this command.
 * @returns a new spec carrying the augmented environment.
 */
function withLlmEnvironment(spec, encoding) {
  if (spec === null || typeof spec !== 'object') return spec
  const base = spec.env !== null && typeof spec.env === 'object' && !Array.isArray(spec.env) ? spec.env : {}
  const env = {}
  for (const [key, value] of Object.entries(base)) {
    if (key.toUpperCase() === ENCODING_MARKER) continue
    env[key] = value
  }
  // The marker is always present for a resolved pwsh spec, including UTF-8:
  // the spawn wrapper strips it again before the real provider sees it.
  env[ENCODING_MARKER] = encoding
  if (environmentKey(env, 'PYTHONIOENCODING') === undefined) {
    env.PYTHONIOENCODING = PYTHON_ENCODING[encoding] ?? 'utf-8'
  }
  if (environmentKey(env, 'PYTHONUTF8') === undefined) {
    // Keep Python's UTF-8 mode in step with the selected output encoding.
    // An ambient PYTHONUTF8=1 must not turn a GBK/GB18030 command's Python
    // output into UTF-8 bytes that the GBK decoder would then garble.
    env.PYTHONUTF8 = encoding === 'utf-8' ? '1' : '0'
  }
  return { ...spec, env }
}

/**
 * Determine the encoding a spec was resolved with.
 * @param spec - shell spec.
 * @param fallback - encoding to use when the spec carries no marker.
 * @returns the canonical encoding id.
 */
function encodingOfSpec(spec, fallback) {
  const key = environmentKey(spec?.env, ENCODING_MARKER)
  if (key === undefined) return fallback
  return normalizeLlmEncoding(spec.env[key])
}

/**
 * Count trailing bytes that may still grow into a complete GBK/GB18030
 * character when the next chunk arrives. The parser follows the WHATWG
 * gb18030 decoder's byte grammar (ASCII, two-byte sequences, and four-byte
 * sequences starting with a digit second byte). Node's `TextDecoder('gbk')`
 * uses the same grammar, so a four-byte prefix is held even in GBK mode.
 * @param bytes - complete retained byte slice.
 * @returns 0-3 trailing bytes to hold back.
 */
function incompleteTailLength(bytes) {
  const length = bytes.length
  let index = 0
  while (index < length) {
    const first = bytes[index]
    if (first <= 0x7F || first === 0x80 || first === 0xFF) {
      index += 1
      continue
    }
    // 0x81-0xFE leads a two-byte sequence or a four-byte GB18030 sequence.
    if (index + 1 >= length) return 1
    const second = bytes[index + 1]
    if (second >= 0x30 && second <= 0x39) {
      if (index + 2 >= length) return 2
      const third = bytes[index + 2]
      if (third >= 0x81 && third <= 0xFE) {
        if (index + 3 >= length) return 3
        const fourth = bytes[index + 3]
        if (fourth >= 0x30 && fourth <= 0x39) {
          index += 4
          continue
        }
      }
      // Malformed four-byte prefix: let TextDecoder report it rather than
      // holding bytes forever (or until the stream ends).
      index += 1
      continue
    }
    if ((second >= 0x40 && second <= 0x7E) || (second >= 0x80 && second <= 0xFE)) {
      index += 2
      continue
    }
    index += 1
  }
  return 0
}

/**
 * Convert a snapshot byte view to a Node Buffer.
 * @param value - Buffer, typed array or ArrayBuffer.
 * @returns a Buffer, or undefined when the value is not byte-like.
 */
function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value
  if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  return undefined
}

/**
 * Create the stateless TextDecoder for one encoding, with a UTF-8 fallback if
 * the runtime cannot construct it.
 * @param encoding - canonical encoding id.
 * @returns a decoder function.
 */
function createDecoder(encoding) {
  try {
    const decoder = new TextDecoder(encoding)
    return bytes => decoder.decode(bytes)
  } catch {
    return bytes => Buffer.from(bytes).toString('utf8')
  }
}

/**
 * Wrap one collected-output reader so its incremental reads decode the raw
 * stream bytes with the configured encoding.
 *
 * The original reader already decodes UTF-8 lossily; we keep calling it only
 * for its `lossy` and `spillPath` semantics and read the raw bytes from
 * `snapshot()` instead. Because readers are offset-based and non-consuming,
 * pending incomplete trailing bytes are not buffered here: the returned
 * `nextOffset` simply stops before them, so the next `readFrom` re-reads them
 * together with the following chunk. Once `handle.done` settles the stream is
 * complete and all retained bytes are decoded in one pass.
 * @param reader - original collected reader; must expose `readFrom` and `snapshot`.
 * @param encoding - canonical encoding id.
 * @param state - shared `{ ended }` flag tracking `handle.done` settlement.
 * @returns the replacement `readFrom` function.
 */
function createDecodedRead(reader, encoding, state) {
  const originalReadFrom = reader.readFrom
  const originalSnapshot = reader.snapshot
  const decode = createDecoder(encoding)
  return function readFrom(fromByte) {
    const meta = originalReadFrom.call(reader, fromByte)
    if (meta === null || typeof meta !== 'object') return meta
    let snapshot
    try {
      snapshot = originalSnapshot.call(reader)
    } catch {
      return meta
    }
    if (snapshot === null || typeof snapshot !== 'object') return meta
    const bytes = toBuffer(snapshot.bytes)
    if (bytes === undefined) return meta
    const requested = Number.isFinite(fromByte) ? fromByte : 0
    const fallbackTotal = Number.isFinite(meta.nextOffset) ? meta.nextOffset : bytes.length
    const total = Number.isFinite(snapshot.totalBytes) ? snapshot.totalBytes : fallbackTotal
    const windowStart = total - bytes.length
    const start = Math.min(Math.max(requested - windowStart, 0), bytes.length)
    const slice = bytes.subarray(start)
    let text
    let nextOffset
    if (state.ended) {
      // The stream is closed: decode every remaining byte, including a
      // malformed tail, so no byte is silently dropped.
      text = slice.length > 0 ? decode(slice) : ''
      nextOffset = total
    } else {
      const pending = incompleteTailLength(slice)
      const complete = slice.length - pending
      text = complete > 0 ? decode(slice.subarray(0, complete)) : ''
      nextOffset = windowStart + start + complete
    }
    const result = {
      text,
      nextOffset,
      lossy: typeof meta.lossy === 'boolean' ? meta.lossy : requested < windowStart,
    }
    if (meta.spillPath !== undefined) result.spillPath = meta.spillPath
    return result
  }
}

/**
 * Install true byte-level decoding on a spawned handle's collected readers.
 * A reader without `snapshot()` keeps DSH's native UTF-8 decoding — the only
 * safe fallback, because its `readFrom` text has already been decoded.
 * @param handle - handle returned by the original `spawn()`.
 * @param encoding - canonical encoding id (non-UTF-8).
 * @returns nothing; readers are wrapped in place when possible.
 */
function decodeCollected(handle, encoding) {
  if (handle === null || typeof handle !== 'object') return
  const state = { ended: false }
  try {
    const done = handle.done
    if (done !== null && done !== undefined && typeof done.then === 'function') {
      Promise.resolve(done).then(
        () => { state.ended = true },
        () => { state.ended = true },
      )
    }
  } catch {
    // A handle without a usable done promise keeps incremental semantics.
  }
  const collected = handle.collected
  if (collected === null || typeof collected !== 'object') return
  const seen = new Set()
  for (const name of ['stdout', 'stderr']) {
    const reader = collected[name]
    if (reader === null || typeof reader !== 'object' || typeof reader.readFrom !== 'function') continue
    if (seen.has(reader)) continue
    seen.add(reader)
    if (typeof reader.snapshot !== 'function') continue
    const decoded = createDecodedRead(reader, encoding, state)
    let installed = false
    try {
      Object.defineProperty(reader, 'readFrom', { value: decoded, configurable: true, writable: true })
      installed = reader.readFrom === decoded
    } catch {
      installed = false
    }
    if (installed) continue
    // A frozen reader: replace the collected entry instead, keeping a
    // snapshot() delegate on the wrapper for any other observer.
    const wrapped = { readFrom: decoded }
    try {
      wrapped.snapshot = () => reader.snapshot()
    } catch {
      // Not needed by the executor; the wrapper still decodes.
    }
    try {
      collected[name] = wrapped
      if (collected[name] === wrapped) continue
    } catch {
      // Try a defineProperty replacement before falling back to the handle.
    }
    try {
      Object.defineProperty(collected, name, { value: wrapped, configurable: true, writable: true, enumerable: true })
      if (collected[name] === wrapped) continue
    } catch {
      // Try replacing handle.collected as a last resort.
    }
    try {
      handle.collected = { ...collected, [name]: wrapped }
    } catch {
      // The reader is frozen and cannot be wrapped; DSH's UTF-8 decode stays.
    }
  }
}

/**
 * Install the LLM terminal extension over the mounted shell and subprocess
 * services.
 *
 * The caller should run this inside `ctx.inject(['shell', 'subprocess'], …)` so
 * a late mount or a service restart reinstalls it; the returned disposer
 * restores every own property that was overridden.
 * @param services - context-like object exposing `get` (and, for callers, `effect`).
 * @param options - installation options.
 * @param options.readConfig - callback returning the live normalized config.
 * @param options.warn - warning sink for diagnostics.
 * @returns a disposer restoring the original shell/subprocess instances.
 */
export function installLlmTerminal(services, options = {}) {
  const readConfig = options?.readConfig
  const warnSink = options?.warn
  const warn = (message, error) => {
    try {
      if (typeof warnSink === 'function') warnSink(message, error)
    } catch {
      // Logging must never break command execution.
    }
  }
  const warned = new Set()
  const warnOnce = (key, message, error) => {
    if (warned.has(key)) return
    warned.add(key)
    warn(message, error)
  }
  const liveConfig = () => readLlmConfig(readConfig)

  const shell = unwrapService(readService(services, 'shell'))
  const subprocess = unwrapService(readService(services, 'subprocess'))
  if (shell === null || shell === undefined || subprocess === null || subprocess === undefined) {
    warn('better-terminal: shell/subprocess services are unavailable; LLM terminal settings stay inactive')
    return () => {}
  }
  if (
    Reflect.getOwnPropertyDescriptor(shell, INSTALL_MARK) !== undefined
    || Reflect.getOwnPropertyDescriptor(subprocess, INSTALL_MARK) !== undefined
  ) {
    warn('better-terminal: the LLM terminal extension is already installed; skipping duplicate installation')
    return () => {}
  }

  let program
  try {
    program = shell.program
  } catch (error) {
    warn('better-terminal: reading shell.program failed; LLM terminal settings stay inactive', error)
    return () => {}
  }
  if (program === null || typeof program !== 'object' || program.dialect !== 'pwsh') {
    const { command, encoding } = liveConfig()
    if (command !== '' || encoding !== 'utf-8') {
      const dialect = program !== null && typeof program === 'object' ? String(program.dialect) : 'unknown'
      warn(`better-terminal: the mounted shell is not a PowerShell dialect (dialect "${dialect}"); LLM terminal settings are ignored`)
    }
    return () => {}
  }

  const programDescriptor = findDescriptor(shell, 'program')
  const restorers = []
  const token = {}
  let disposed = false
  // The encoding feature needs the spawn wrapper (marker strip + decoding) and
  // the resolve wrapper (marker + Python env). The argv wrapper is needed only
  // for GBK/GB18030 preamble switching; without it, UTF-8 still works and a
  // non-UTF-8 choice safely falls back to UTF-8 instead of decoding a stream
  // whose PowerShell preamble still says UTF-8.
  let canTrackEncoding = false
  let canRewritePreamble = false
  const effectiveEncoding = () => {
    const requested = liveConfig().encoding
    if (requested === 'utf-8') return 'utf-8'
    if (canRewritePreamble) return requested
    warnOnce('preamble', 'better-terminal: shell.argv could not be wrapped; LLM terminal output encoding falls back to UTF-8')
    return 'utf-8'
  }

  const installMark = (target) => {
    try {
      Object.defineProperty(target, INSTALL_MARK, { value: token, configurable: true, writable: true })
    } catch {
      // Without the marker duplicate detection is weaker; patching can proceed.
    }
  }

  // 1. The spawn wrapper strips the internal marker and decodes collected
  //    readers for non-UTF-8 encodings. Without it the marker must not be
  //    injected, so the encoding feature stays off when it cannot be installed.
  const spawnRestore = overrideMethod(subprocess, 'spawn', originalSpawn => function spawn(spec) {
    if (!canTrackEncoding || spec === null || typeof spec !== 'object') return originalSpawn.call(this, spec)
    const env = spec.env
    const markerKey = environmentKey(env, ENCODING_MARKER)
    if (markerKey === undefined) return originalSpawn.call(this, spec)
    const encoding = normalizeLlmEncoding(env[markerKey])
    const cleanEnv = {}
    for (const [key, value] of Object.entries(env)) {
      if (key.toUpperCase() === ENCODING_MARKER) continue
      cleanEnv[key] = value
    }
    const nextSpec = { ...spec, env: cleanEnv }
    const handle = originalSpawn.call(this, nextSpec)
    if (encoding !== 'utf-8') {
      try {
        decodeCollected(handle, encoding)
      } catch (error) {
        warnOnce('decode', 'better-terminal: decoding LLM terminal output failed; keeping DSH decoding', error)
      }
    }
    return handle
  })

  // 2. resolve(): stamp the encoding marker and Python stdio defaults into the
  //    spec environment so only pwsh commands get them (and only they are
  //    decoded by the spawn wrapper).
  const resolveRestore = overrideMethod(shell, 'resolve', originalResolve => function resolve(request) {
    const spec = originalResolve.call(this, request)
    if (!canTrackEncoding) return spec
    try {
      return withLlmEnvironment(spec, effectiveEncoding())
    } catch (error) {
      warnOnce('resolve', 'better-terminal: preparing the LLM terminal environment failed', error)
      return spec
    }
  })

  // 3. argv(): keep the original executable/flags/command and only swap the
  //    encoding preamble. The sandbox executor's confine() calls this.argv(),
  //    so the confined path receives the rewritten argv too.
  const argvRestore = overrideMethod(shell, 'argv', originalArgv => function argv(spec) {
    const original = originalArgv.call(this, spec)
    if (!canTrackEncoding || !canRewritePreamble || !Array.isArray(original)) return original
    try {
      const encoding = encodingOfSpec(spec, effectiveEncoding())
      return rewriteArgv(original, encoding)
    } catch (error) {
      warnOnce('argv', 'better-terminal: rewriting the LLM terminal encoding preamble failed', error)
      return original
    }
  })

  // 4. program: report the configured executable while preserving the dialect
  //    and falling back to the shipped executable when no command is set.
  let programRestore
  if (programDescriptor !== undefined) {
    const baseGet = typeof programDescriptor.get === 'function'
      ? function readProgram() { return programDescriptor.get.call(this) }
      : function readProgram() { return programDescriptor.value }
    try {
      const getter = function program() {
        const base = baseGet.call(this)
        if (base === null || typeof base !== 'object') return base
        if (base.dialect !== 'pwsh') return base
        const { command } = liveConfig()
        if (command === '') return base
        return { ...base, executable: command }
      }
      const own = Reflect.getOwnPropertyDescriptor(shell, 'program')
      Object.defineProperty(shell, 'program', {
        get: getter,
        configurable: true,
        enumerable: own?.enumerable ?? false,
      })
      programRestore = () => {
        const current = Reflect.getOwnPropertyDescriptor(shell, 'program')
        if (current === undefined || current.get !== getter) return
        try {
          if (own !== undefined) Object.defineProperty(shell, 'program', own)
          else Reflect.deleteProperty(shell, 'program')
        } catch {
          // The instance became non-configurable; the getter stays wrapped.
        }
      }
    } catch (error) {
      warn('better-terminal: overriding shell.program failed; the LLM terminal location is ignored', error)
    }
  } else {
    warn('better-terminal: shell.program is not readable; the LLM terminal location is ignored')
  }

  if (spawnRestore === undefined) {
    warn('better-terminal: wrapping subprocess.spawn failed; LLM terminal output encoding is disabled')
  } else if (resolveRestore === undefined) {
    warn('better-terminal: wrapping shell.resolve failed; LLM terminal output encoding is disabled')
  } else {
    canTrackEncoding = true
    canRewritePreamble = argvRestore !== undefined
    if (!canRewritePreamble) {
      warn('better-terminal: wrapping shell.argv failed; GBK/GB18030 output encoding is disabled')
    }
  }

  installMark(shell)
  installMark(subprocess)
  for (const restore of [programRestore, spawnRestore, resolveRestore, argvRestore]) {
    if (typeof restore === 'function') restorers.push(restore)
  }

  return () => {
    if (disposed) return
    disposed = true
    canTrackEncoding = false
    canRewritePreamble = false
    for (const restore of restorers.reverse()) {
      try {
        restore()
      } catch {
        // Continue restoring the remaining instance members.
      }
    }
    for (const target of [shell, subprocess]) {
      try {
        if (Reflect.getOwnPropertyDescriptor(target, INSTALL_MARK)?.value === token) {
          Reflect.deleteProperty(target, INSTALL_MARK)
        }
      } catch {
        // The marker is advisory only.
      }
    }
  }
}
