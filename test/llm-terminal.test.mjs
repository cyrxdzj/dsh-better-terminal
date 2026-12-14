/**
 * Local harness for the LLM terminal extension: exercises the shell/subprocess
 * overrides against fake executor and subprocess services, including the
 * byte-level GBK/GB18030 decoding across chunk boundaries.
 */
import assert from 'node:assert/strict'
import { apply, Config } from '../index.js'
import {
  ENCODING_MARKER,
  UTF8_PREAMBLE,
  installLlmTerminal,
  normalizeLlmEncoding,
} from '../lib/llm-terminal.js'

const DEFAULT_PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const GBK_PREAMBLE = '[Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding(936); $OutputEncoding = [System.Text.Encoding]::GetEncoding(936); '
const GB18030_PREAMBLE = '[Console]::OutputEncoding = [System.Text.Encoding]::GetEncoding(54936); $OutputEncoding = [System.Text.Encoding]::GetEncoding(54936); '
const PWSH7 = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'

/** GBK bytes of "中文测试\r\n". */
const GBK_TEXT = 'd6d0cec4b2e2cad40d0a'
/** GBK bytes of "错误". */
const GBK_ERROR = 'b4edcef3'
/** GB18030 bytes of "中文😀𠀀". */
const GB18030_TEXT = 'd6d0cec49439fc3695328236'

const resolve = raw => Config['~standard'].validate(raw).value
const save = (ref, raw) => { ref[Symbol.for('cosmokit.volatile.write')](resolve(raw).get()) }

/** Read an environment key with Windows' case-insensitive semantics. */
function markerKeyOf(env) {
  if (env === null || typeof env !== 'object') return undefined
  return Object.keys(env).find(key => key.toUpperCase() === ENCODING_MARKER)
}

// ------------------------------------------------------------- fakes ------

/** A stand-in for dsh-subprocess-local's OutputCollector (offset reads + snapshot). */
class FakeCollector {
  constructor(options = {}) {
    this.chunks = []
    this.total = 0
    this.bytes = 0
    this.maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY
    this.spillPath = options.spillPath
  }

  push(chunk) {
    const buffer = Buffer.from(chunk)
    this.total += buffer.length
    this.chunks.push(buffer)
    this.bytes += buffer.length
    while (this.bytes > this.maxBytes) {
      const excess = this.bytes - this.maxBytes
      const head = this.chunks[0]
      if (head.length <= excess) {
        this.chunks.shift()
        this.bytes -= head.length
      } else {
        this.chunks[0] = head.subarray(excess)
        this.bytes -= excess
      }
    }
  }

  snapshot() {
    return { bytes: Buffer.concat(this.chunks), totalBytes: this.total }
  }

  readFrom(fromByte) {
    const bytes = Buffer.concat(this.chunks)
    const windowStart = this.total - bytes.length
    const lossy = fromByte < windowStart
    const slice = lossy ? bytes : bytes.subarray(Math.max(0, fromByte - windowStart))
    return {
      text: slice.toString('utf8'),
      nextOffset: this.total,
      lossy,
      ...this.spillPath !== undefined ? { spillPath: this.spillPath } : {},
    }
  }
}

/** A reader without snapshot(): the extension must fall back to DSH's decode. */
class NoSnapshotCollector extends FakeCollector {
  constructor() {
    super()
    this.snapshot = undefined
  }
}

/**
 * Build a handle shaped like the local subprocess provider's: collected
 * readers, a done promise and the remaining no-op surface.
 */
function createHandle(spec, options = {}) {
  const stdout = options.stdout ?? new FakeCollector()
  const stderr = options.stderr ?? new FakeCollector()
  let resolveDone
  let rejectDone
  const done = new Promise((resolvePromise, rejectPromise) => {
    resolveDone = resolvePromise
    rejectDone = rejectPromise
  })
  return {
    collected: { stdout, stderr },
    done,
    stdin: undefined,
    stdout: undefined,
    stderr: undefined,
    control: undefined,
    terminate() {},
    async waitForExit() { return true },
    resolveDone(outcome = { exitCode: 0, signal: null }) { resolveDone(outcome) },
    rejectDone(error) { rejectDone(error) },
  }
}

/** A stand-in for the local subprocess runtime's spawn surface. */
class FakeSubprocess {
  constructor() {
    this.spawns = []
    this.handles = []
    this.nextHandle = undefined
  }

  spawn(spec) {
    this.spawns.push(spec)
    const handle = typeof this.nextHandle === 'function' ? this.nextHandle(spec) : createHandle(spec)
    this.handles.push(handle)
    this.last = handle
    return handle
  }
}

/**
 * A stand-in for the pwsh-sandbox executor: `program` and `argv` mirror
 * dsh-pwsh-local, `resolve` mirrors PwshLocalExecutor.resolve, and `execute`
 * either uses the plain argv or confines it through `this.argv()` the way
 * SandboxPwshExecutor.confine does.
 */
class FakeShell {
  constructor(subprocess, options = {}) {
    this.ctx = { subprocess }
    this.pwshPath = options.pwshPath ?? DEFAULT_PS
    this.dialect = options.dialect ?? 'pwsh'
    this.confined = options.confined ?? false
    this.confinedArgvs = []
    this.executions = []
    this.lastSpawnSpec = undefined
  }

  get program() {
    return { dialect: this.dialect, executable: this.pwshPath }
  }

  resolve(request) {
    const spec = {
      command: request.command,
      workdir: request.workdir ?? 'C:\\work\\demo',
      timeoutMs: request.timeoutMs ?? 1000,
      onExpiry: request.onExpiry ?? 'kill',
      stdoutMaxBytes: request.stdoutMaxBytes ?? 64000,
      sandboxPolicy: undefined,
    }
    if (request.signal !== undefined) spec.signal = request.signal
    if (request.stdin !== undefined) spec.stdin = request.stdin
    if (request.env !== undefined) spec.env = request.env
    if (request.dshEnv !== undefined) spec.dshEnv = request.dshEnv
    return spec
  }

  argv(spec) {
    return [
      this.program.executable,
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `${UTF8_PREAMBLE}${spec.command}`,
    ]
  }

  spawnSpec(spec, argv) {
    const spawn = {
      argv: [...argv],
      cwd: spec.workdir,
      stdio: {
        stdin: spec.stdin !== undefined ? { data: spec.stdin } : 'ignore',
        stdout: { maxBytes: spec.stdoutMaxBytes },
        stderr: { maxBytes: 64000 },
      },
      graceMs: 3000,
      env: { NO_COLOR: '1', PAGER: 'cat', GIT_PAGER: 'cat', ...spec.env, ...spec.dshEnv },
    }
    if (spec.signal !== undefined) spawn.signal = spec.signal
    return spawn
  }

  executeArgv(spec, argv) {
    const spawnSpec = this.spawnSpec(spec, argv)
    this.lastSpawnSpec = spawnSpec
    return this.ctx.subprocess.spawn(spawnSpec)
  }

  async execute(spec) {
    this.executions.push(spec)
    if (!this.confined) return this.executeArgv(spec, this.argv(spec))
    // Mirrors SandboxPwshExecutor.confine(): the confining subclass obtains its
    // base argv through `this.argv(spec)`, exactly the method we override.
    const argv = this.argv(spec)
    this.confinedArgvs.push(argv)
    return this.executeArgv(spec, ['C:\\sandbox\\acl-runner.exe', '--', ...argv])
  }
}

/**
 * Create a Host context and apply the plugin to it. Injections wait for the
 * shell/subprocess pair; with `autoInject: false` the test mounts them later.
 */
function createHost({ config, shell, subprocess, services, autoInject = true }) {
  const log = []
  const effects = []
  const pending = []
  const serviceMap = services ?? { shell, subprocess }
  const ctx = {
    logger: {
      warn: (...args) => { log.push(['warn', ...args]) },
      info: (...args) => { log.push(['info', ...args]) },
      debug: (...args) => { log.push(['debug', ...args]) },
      error: (...args) => { log.push(['error', ...args]) },
    },
    fiber: { id: 'fake-llm-fiber' },
    effect(callback, label) {
      effects.push({ label, dispose: callback() })
    },
    inject(names, callback) {
      if (!(names.includes('shell') && names.includes('subprocess'))) return
      const serviceCtx = {
        get: name => serviceMap[name],
        effect: (cb, label) => { effects.push({ label, dispose: cb() }) },
      }
      if (autoInject) callback(serviceCtx)
      else pending.push(() => callback(serviceCtx))
    },
    get: name => serviceMap[name],
  }
  apply(ctx, config)
  return {
    log,
    effects,
    pending,
    mount() {
      for (const entry of pending.splice(0)) entry()
    },
    dispose() {
      for (const effect of effects.splice(0)) {
        try {
          effect.dispose()
        } catch (error) {
          log.push(['dispose-error', String(error)])
        }
      }
    },
  }
}

/** Resolve and execute one command through the (possibly patched) fake shell. */
async function runCommand(shell, command, request = {}) {
  const spec = shell.resolve({ command, ...request })
  const handle = await shell.execute(spec)
  return { spec, handle, spawn: shell.ctx.subprocess.spawns.at(-1) }
}

// ------------------------------------------------------------------ tests ----

// 1. Defaults: the LLM terminal fields default to automatic location + UTF-8,
//    and nothing about the shipped command path changes.
{
  const config = resolve({})
  assert.deepEqual(config.get(), {
    profiles: [],
    defaultProfileId: '',
    includeDiscovered: true,
    palette: 'campbell',
    llmTerminalCommand: '',
    llmTerminalEncoding: 'utf-8',
  })
  assert.equal(normalizeLlmEncoding(undefined), 'utf-8')
  assert.equal(normalizeLlmEncoding(' GBK '), 'gbk')
  assert.equal(normalizeLlmEncoding('gb18030'), 'gb18030')
  assert.equal(normalizeLlmEncoding('latin1'), 'utf-8')

  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })

  assert.deepEqual(shell.program, { dialect: 'pwsh', executable: DEFAULT_PS })
  const command = "Write-Output 'hi'"
  const { spec, handle, spawn } = await runCommand(shell, command)
  assert.deepEqual(spawn.argv, [
    DEFAULT_PS, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${UTF8_PREAMBLE}${command}`,
  ])
  assert.equal(markerKeyOf(spec.env), ENCODING_MARKER)
  assert.equal(spec.env[ENCODING_MARKER], 'utf-8')
  assert.equal(spec.env.PYTHONIOENCODING, 'utf-8')
  assert.equal(spec.env.PYTHONUTF8, '1')
  // The marker is stripped before the child environment is built.
  assert.equal(markerKeyOf(spawn.env), undefined)
  assert.equal(spawn.env.PYTHONIOENCODING, 'utf-8')
  assert.equal(spawn.env.PYTHONUTF8, '1')
  assert.equal(spawn.env.NO_COLOR, '1')
  // UTF-8 keeps DSH's native reader untouched.
  assert.equal(handle.collected.stdout.readFrom, FakeCollector.prototype.readFrom)
  handle.collected.stdout.push(Buffer.from('中文', 'utf8'))
  handle.resolveDone()
  await handle.done
  assert.deepEqual(handle.collected.stdout.readFrom(0), { text: '中文', nextOffset: 6, lossy: false })
  host.dispose()
}

// 2. Terminal location: the configured executable replaces shell.program's
//    executable (dialect preserved), argv[0] follows, and the sandbox confine
//    path still builds its argv through this.argv().
{
  const config = resolve({
    profiles: [],
    llmTerminalCommand: PWSH7,
    llmTerminalEncoding: 'utf-8',
  })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })

  assert.deepEqual(shell.program, { dialect: 'pwsh', executable: PWSH7 })
  const command = 'Get-Location'
  const plain = await runCommand(shell, command)
  assert.deepEqual(plain.spawn.argv, [
    PWSH7, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${UTF8_PREAMBLE}${command}`,
  ])
  assert.equal(plain.spawn.argv.length, 6)

  shell.confined = true
  const confined = await runCommand(shell, command)
  const expectedArgv = [PWSH7, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${UTF8_PREAMBLE}${command}`]
  assert.deepEqual(shell.confinedArgvs.at(-1), expectedArgv, 'confine must receive the configured argv')
  assert.deepEqual(confined.spawn.argv, ['C:\\sandbox\\acl-runner.exe', '--', ...expectedArgv])
  assert.deepEqual(shell.program, { dialect: 'pwsh', executable: PWSH7 }, 'confine keeps the pwsh dialect')
  shell.confined = false

  // A bare PATH command is passed through unchanged; clearing it restores the
  // shipped executable.
  save(config, { profiles: [], llmTerminalCommand: 'powershell.exe', llmTerminalEncoding: 'utf-8' })
  assert.equal(shell.program.executable, 'powershell.exe')
  assert.equal((await runCommand(shell, 'dir')).spawn.argv[0], 'powershell.exe')
  save(config, { profiles: [], llmTerminalCommand: '   ', llmTerminalEncoding: 'utf-8' })
  assert.equal(shell.program.executable, DEFAULT_PS, 'a whitespace command counts as automatic')
  assert.equal((await runCommand(shell, 'dir')).spawn.argv[0], DEFAULT_PS)
  host.dispose()
}

// 3. UTF-8 environment injection: PYTHONIOENCODING/PYTHONUTF8 defaults are
//    added, explicit caller values are preserved, and non-shell spawns are
//    neither stripped nor decoded.
{
  const config = resolve({ profiles: [], llmTerminalEncoding: 'utf-8' })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })

  const callerEnv = { FOO: 'bar' }
  const { spec, spawn } = await runCommand(shell, 'python -c "print(1)"', { env: callerEnv })
  assert.deepEqual(callerEnv, { FOO: 'bar' }, 'the caller request env must not be mutated')
  assert.equal(spec.env.FOO, 'bar')
  assert.equal(spec.env.PYTHONIOENCODING, 'utf-8')
  assert.equal(spec.env.PYTHONUTF8, '1')
  assert.equal(markerKeyOf(spawn.env), undefined)
  assert.equal(spawn.env.FOO, 'bar')
  assert.equal(spawn.env.PYTHONIOENCODING, 'utf-8')
  assert.equal(spawn.env.PYTHONUTF8, '1')

  // Explicit caller values win, case-insensitively.
  const explicit = await runCommand(shell, 'python -c "print(1)"', {
    env: { PYTHONIOENCODING: 'gbk', PYTHONUTF8: '0' },
  })
  assert.equal(explicit.spec.env.PYTHONIOENCODING, 'gbk')
  assert.equal(explicit.spec.env.PYTHONUTF8, '0')
  assert.equal(explicit.spawn.env.PYTHONIOENCODING, 'gbk')
  assert.equal(explicit.spawn.env.PYTHONUTF8, '0')

  const lowercase = await runCommand(shell, 'python -c "print(1)"', {
    env: { pythonioencoding: 'cp1252' },
  })
  assert.equal(lowercase.spec.env.pythonioencoding, 'cp1252')
  assert.equal(lowercase.spec.env.PYTHONIOENCODING, undefined, 'no case-duplicate may be injected')
  assert.equal(lowercase.spec.env.PYTHONUTF8, '1')

  // A direct subprocess.spawn() call (not routed through ctx.shell) is not a
  // pwsh command: nothing is decoded and no marker is required.
  const direct = subprocess.spawn({
    argv: ['C:\\tool.exe'],
    cwd: 'C:\\work',
    stdio: { stdin: 'ignore', stdout: { maxBytes: 64000 }, stderr: { maxBytes: 64000 } },
    graceMs: 1000,
    env: { FOO: 'bar' },
  })
  assert.deepEqual(subprocess.spawns.at(-1).env, { FOO: 'bar' })
  assert.equal(direct.collected.stdout.readFrom, FakeCollector.prototype.readFrom)
  direct.collected.stdout.push(Buffer.from('d6d0cec4', 'hex'))
  assert.notEqual(direct.collected.stdout.readFrom(0).text, '中文')
  assert.equal(direct.collected.stdout.readFrom(0).text, Buffer.from('d6d0cec4', 'hex').toString('utf8'))
  host.dispose()
}

// 4. GBK: the encoding preamble is rewritten to code page 936, Python is asked
//    for GBK output, the marker never reaches the child, and stdout/stderr
//    bytes are decoded as GBK.
{
  const config = resolve({ profiles: [], llmTerminalEncoding: 'gbk' })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })

  const command = "Write-Output '中文测试'"
  const { spec, handle, spawn } = await runCommand(shell, command)
  assert.deepEqual(spawn.argv, [
    DEFAULT_PS, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${GBK_PREAMBLE}${command}`,
  ])
  assert.ok(!spawn.argv[5].includes('[System.Text.UTF8Encoding]'), 'the UTF-8 preamble must be replaced')
  assert.equal(spec.env[ENCODING_MARKER], 'gbk')
  assert.equal(spec.env.PYTHONIOENCODING, 'gbk')
  assert.equal(spec.env.PYTHONUTF8, '0')
  assert.equal(markerKeyOf(spawn.env), undefined)
  assert.equal(spawn.env.PYTHONIOENCODING, 'gbk')
  assert.equal(spawn.env.NO_COLOR, '1')

  assert.notEqual(handle.collected.stdout.readFrom, FakeCollector.prototype.readFrom)
  handle.collected.stdout.push(Buffer.from(GBK_TEXT, 'hex'))
  handle.collected.stderr.push(Buffer.from(GBK_ERROR, 'hex'))
  handle.resolveDone()
  await handle.done
  assert.deepEqual(handle.collected.stdout.readFrom(0), { text: '中文测试\r\n', nextOffset: 10, lossy: false })
  assert.deepEqual(handle.collected.stderr.readFrom(0), { text: '错误', nextOffset: 4, lossy: false })
  // Repeated batch reads stay idempotent.
  assert.equal(handle.collected.stdout.readFrom(0).text, '中文测试\r\n')
  host.dispose()
}

// 5. GB18030: code page 54936 preamble, Python GB18030 stdio, and four-byte
//    sequence decoding.
{
  const config = resolve({ profiles: [], llmTerminalEncoding: 'gb18030' })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })

  const command = "Write-Output '中文😀𠀀'"
  const { spec, handle, spawn } = await runCommand(shell, command)
  assert.deepEqual(spawn.argv, [
    DEFAULT_PS, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `${GB18030_PREAMBLE}${command}`,
  ])
  assert.ok(spawn.argv[5].includes('GetEncoding(54936)'))
  assert.equal(spec.env[ENCODING_MARKER], 'gb18030')
  assert.equal(spec.env.PYTHONIOENCODING, 'gb18030')
  assert.equal(spec.env.PYTHONUTF8, '0')
  assert.equal(markerKeyOf(spawn.env), undefined)
  assert.equal(spawn.env.PYTHONIOENCODING, 'gb18030')
  assert.equal(spawn.env.PYTHONUTF8, '0')

  handle.collected.stdout.push(Buffer.from(GB18030_TEXT, 'hex'))
  handle.resolveDone()
  await handle.done
  assert.deepEqual(handle.collected.stdout.readFrom(0), { text: '中文😀𠀀', nextOffset: 12, lossy: false })
  host.dispose()
}

// 6. Incremental GBK reads: a multibyte character split across chunks is held
//    back until its last byte arrives, never replaced or dropped; a trailing
//    incomplete byte is flushed when handle.done settles.
{
  const config = resolve({ profiles: [], llmTerminalEncoding: 'gbk' })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })

  const { handle } = await runCommand(shell, 'Write-Output x')
  const collector = handle.collected.stdout
  const reader = handle.collected.stdout
  assert.deepEqual(reader.readFrom(0), { text: '', nextOffset: 0, lossy: false })

  // First byte of "中" alone: nothing may be emitted and the offset must stay
  // at the pending byte.
  collector.push(Buffer.from([0xD6]))
  assert.deepEqual(reader.readFrom(0), { text: '', nextOffset: 0, lossy: false })
  assert.deepEqual(reader.readFrom(0), { text: '', nextOffset: 0, lossy: false })
  // Completing "中" releases both bytes at once.
  collector.push(Buffer.from([0xD0]))
  let read = reader.readFrom(0)
  assert.deepEqual(read, { text: '中', nextOffset: 2, lossy: false })
  assert.equal(read.text.includes('\uFFFD'), false)

  // First byte of "文" alone: held; then the rest completes it.
  collector.push(Buffer.from([0xCE]))
  assert.deepEqual(reader.readFrom(2), { text: '', nextOffset: 2, lossy: false })
  collector.push(Buffer.from([0xC4]))
  read = reader.readFrom(2)
  assert.deepEqual(read, { text: '文', nextOffset: 4, lossy: false })
  assert.equal(read.text.includes('\uFFFD'), false)
  collector.push(Buffer.from([0x0D, 0x0A]))
  assert.deepEqual(reader.readFrom(4), { text: '\r\n', nextOffset: 6, lossy: false })

  // Several chunks where the split falls inside the first byte of a character
  // and the offset is read from zero each time.
  collector.push(Buffer.from([0xD6, 0xD0, 0xCE]))
  read = reader.readFrom(6)
  assert.deepEqual(read, { text: '中', nextOffset: 8, lossy: false })
  collector.push(Buffer.from([0xC4]))
  read = reader.readFrom(8)
  assert.deepEqual(read, { text: '文', nextOffset: 10, lossy: false })
  assert.equal(reader.readFrom(0).text, '中文\r\n中文')
  assert.equal(reader.readFrom(0).text.includes('\uFFFD'), false)

  // An incomplete lead byte at stream end is held while the stream is live and
  // decoded (as a replacement character) once handle.done settles.
  collector.push(Buffer.from([0xCE]))
  assert.deepEqual(reader.readFrom(10), { text: '', nextOffset: 10, lossy: false })
  handle.resolveDone()
  await handle.done
  assert.deepEqual(reader.readFrom(10), { text: '\uFFFD', nextOffset: 11, lossy: false })
  assert.equal(reader.readFrom(0).text, '中文\r\n中文\uFFFD')
  assert.equal(reader.readFrom(0).nextOffset, 11)
  host.dispose()
}

// 7. Incremental GB18030 reads: two-, three- and four-byte prefixes are held
//    until complete, and mixed GBK/GB18030 text decodes correctly.
{
  const config = resolve({ profiles: [], llmTerminalEncoding: 'gb18030' })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })

  const { handle } = await runCommand(shell, 'Write-Output x')
  const collector = handle.collected.stdout
  const reader = handle.collected.stdout

  // 😀 = 94 39 FC 36
  collector.push(Buffer.from([0x94, 0x39]))
  assert.deepEqual(reader.readFrom(0), { text: '', nextOffset: 0, lossy: false })
  collector.push(Buffer.from([0xFC]))
  assert.deepEqual(reader.readFrom(0), { text: '', nextOffset: 0, lossy: false })
  collector.push(Buffer.from([0x36]))
  assert.deepEqual(reader.readFrom(0), { text: '😀', nextOffset: 4, lossy: false })

  // 𠀀 = 95 32 82 36
  collector.push(Buffer.from([0x95]))
  assert.deepEqual(reader.readFrom(4), { text: '', nextOffset: 4, lossy: false })
  collector.push(Buffer.from([0x32, 0x82]))
  assert.deepEqual(reader.readFrom(4), { text: '', nextOffset: 4, lossy: false })
  collector.push(Buffer.from([0x36]))
  assert.deepEqual(reader.readFrom(4), { text: '𠀀', nextOffset: 8, lossy: false })

  // Mixed with two-byte characters: 中 = D6 D0, 文 = CE C4.
  collector.push(Buffer.from([0xD6, 0xD0, 0xCE]))
  assert.deepEqual(reader.readFrom(8), { text: '中', nextOffset: 10, lossy: false })
  collector.push(Buffer.from([0xC4]))
  assert.deepEqual(reader.readFrom(10), { text: '文', nextOffset: 12, lossy: false })

  // An incomplete four-byte prefix at stream end is held, then flushed as one
  // replacement character when handle.done settles.
  collector.push(Buffer.from([0x94, 0x39]))
  assert.deepEqual(reader.readFrom(12), { text: '', nextOffset: 12, lossy: false })
  handle.resolveDone()
  await handle.done
  const flushed = reader.readFrom(12)
  assert.equal(flushed.nextOffset, 14)
  assert.equal(flushed.text, '\uFFFD')
  assert.equal(reader.readFrom(0).text, '😀𠀀中文\uFFFD')
  host.dispose()
}

// 8. Lossy/spillPath semantics are preserved from the original reader, and a
//    reader without snapshot() safely falls back to DSH's native decoding.
{
  const config = resolve({ profiles: [], llmTerminalEncoding: 'gbk' })
  const subprocess = new FakeSubprocess()
  subprocess.nextHandle = () => createHandle(undefined, {
    stdout: new FakeCollector({ maxBytes: 2, spillPath: 'C:\\spill\\stdout.log' }),
  })
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })

  const { handle } = await runCommand(shell, 'Write-Output x')
  const collector = handle.collected.stdout
  const reader = handle.collected.stdout
  collector.push(Buffer.from([0xD6, 0xD0]))
  collector.push(Buffer.from([0xCE, 0xC4]))
  collector.push(Buffer.from([0x0D, 0x0A]))
  // Only 0D 0A remains in the 2-byte window; the read is lossy and keeps the
  // spill path the original reader reported.
  const lossyRead = reader.readFrom(0)
  assert.equal(lossyRead.lossy, true)
  assert.equal(lossyRead.spillPath, 'C:\\spill\\stdout.log')
  assert.equal(lossyRead.text, '\r\n')
  assert.equal(lossyRead.nextOffset, 6)
  const inWindow = reader.readFrom(4)
  assert.equal(inWindow.lossy, false)
  assert.equal(inWindow.spillPath, 'C:\\spill\\stdout.log')
  assert.equal(inWindow.text, '\r\n')
  assert.equal(inWindow.nextOffset, 6)

  // No snapshot(): keep DSH's own reader instead of mis-decoding its text.
  const noSnapshot = new NoSnapshotCollector()
  subprocess.nextHandle = () => createHandle(undefined, { stdout: noSnapshot })
  const fallback = await runCommand(shell, 'Write-Output x')
  assert.equal(fallback.handle.collected.stdout.readFrom, NoSnapshotCollector.prototype.readFrom)
  noSnapshot.push(Buffer.from('d6d0cec4', 'hex'))
  fallback.handle.resolveDone()
  await fallback.handle.done
  const native = fallback.handle.collected.stdout.readFrom(0)
  assert.equal(native.text, Buffer.from('d6d0cec4', 'hex').toString('utf8'))
  assert.notEqual(native.text, '中文')

  // A frozen reader cannot be patched in place; the collected entry is
  // replaced by a decoding wrapper instead.
  const backing = new FakeCollector()
  const frozenReader = Object.freeze({
    readFrom: fromByte => backing.readFrom(fromByte),
    snapshot: () => backing.snapshot(),
  })
  subprocess.nextHandle = () => createHandle(undefined, { stdout: frozenReader })
  const frozen = await runCommand(shell, 'Write-Output x')
  assert.notEqual(frozen.handle.collected.stdout, frozenReader)
  backing.push(Buffer.from('d6d0cec4', 'hex'))
  frozen.handle.resolveDone()
  await frozen.handle.done
  assert.equal(frozen.handle.collected.stdout.readFrom(0).text, '中文')
  host.dispose()
}

// 9. Live configuration: a save takes effect on the next command, switching
//    command/encoding both ways with no restart. A spec resolved before a save
//    keeps its own marker so its preamble and decoder stay consistent.
{
  const config = resolve({ profiles: [], llmTerminalEncoding: 'utf-8' })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })

  const first = await runCommand(shell, 'cmd1')
  assert.equal(first.spawn.argv[0], DEFAULT_PS)
  assert.ok(first.spawn.argv[5].startsWith(UTF8_PREAMBLE))
  assert.equal(first.spawn.env.PYTHONIOENCODING, 'utf-8')
  assert.equal(first.handle.collected.stdout.readFrom, FakeCollector.prototype.readFrom)

  save(config, { profiles: [], llmTerminalCommand: 'powershell.exe', llmTerminalEncoding: 'gbk' })
  assert.equal(shell.program.executable, 'powershell.exe')
  const second = await runCommand(shell, 'cmd2')
  assert.equal(second.spawn.argv[0], 'powershell.exe')
  assert.ok(second.spawn.argv[5].startsWith(GBK_PREAMBLE))
  assert.equal(second.spawn.env.PYTHONIOENCODING, 'gbk')
  second.handle.collected.stdout.push(Buffer.from('d6d0cec4', 'hex'))
  second.handle.resolveDone()
  await second.handle.done
  assert.equal(second.handle.collected.stdout.readFrom(0).text, '中文')

  save(config, { profiles: [], llmTerminalCommand: 'powershell.exe', llmTerminalEncoding: 'gb18030' })
  const third = await runCommand(shell, 'cmd3')
  assert.ok(third.spawn.argv[5].startsWith(GB18030_PREAMBLE))
  assert.equal(third.spawn.env.PYTHONIOENCODING, 'gb18030')
  third.handle.collected.stdout.push(Buffer.from('9439fc36', 'hex'))
  third.handle.resolveDone()
  await third.handle.done
  assert.equal(third.handle.collected.stdout.readFrom(0).text, '😀')

  save(config, { profiles: [], llmTerminalCommand: '', llmTerminalEncoding: 'utf-8' })
  const fourth = await runCommand(shell, 'cmd4')
  assert.equal(fourth.spawn.argv[0], DEFAULT_PS)
  assert.ok(fourth.spawn.argv[5].startsWith(UTF8_PREAMBLE))
  assert.equal(fourth.spawn.env.PYTHONIOENCODING, 'utf-8')
  assert.equal(fourth.handle.collected.stdout.readFrom, FakeCollector.prototype.readFrom)

  // Marker consistency: a spec resolved while GBK was configured keeps the GBK
  // preamble and decoder even if the setting changes before it executes.
  save(config, { profiles: [], llmTerminalCommand: 'powershell.exe', llmTerminalEncoding: 'gbk' })
  const inFlight = shell.resolve({ command: 'cmd5' })
  save(config, { profiles: [], llmTerminalCommand: '', llmTerminalEncoding: 'utf-8' })
  const inFlightHandle = await shell.execute(inFlight)
  const inFlightSpawn = subprocess.spawns.at(-1)
  assert.ok(inFlightSpawn.argv[5].startsWith(GBK_PREAMBLE))
  assert.equal(inFlightSpawn.env.PYTHONIOENCODING, 'gbk')
  inFlightHandle.collected.stdout.push(Buffer.from('d6d0cec4', 'hex'))
  inFlightHandle.resolveDone()
  await inFlightHandle.done
  assert.equal(inFlightHandle.collected.stdout.readFrom(0).text, '中文')
  host.dispose()
}

// 10. Unload: every overridden own property is restored, including pre-existing
//     own methods, and the shell/subprocess behave exactly as before the patch.
{
  const config = resolve({
    profiles: [],
    llmTerminalCommand: 'powershell.exe',
    llmTerminalEncoding: 'gbk',
  })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const originalProgram = shell.program
  const originalResolve = shell.resolve
  const originalArgv = shell.argv
  const originalSpawn = subprocess.spawn
  const host = createHost({ config, shell, subprocess })

  assert.equal(shell.program.executable, 'powershell.exe')
  assert.notEqual(shell.resolve, originalResolve)
  assert.notEqual(shell.argv, originalArgv)
  assert.notEqual(subprocess.spawn, originalSpawn)
  assert.ok(Object.getOwnPropertyDescriptor(shell, 'program') !== undefined)
  assert.ok(Object.getOwnPropertyDescriptor(shell, 'resolve') !== undefined)
  assert.ok(Object.getOwnPropertyDescriptor(shell, 'argv') !== undefined)
  assert.ok(Object.getOwnPropertyDescriptor(subprocess, 'spawn') !== undefined)
  const patched = await runCommand(shell, 'Write-Output 中文')
  assert.equal(patched.spawn.argv[0], 'powershell.exe')
  assert.ok(patched.spawn.argv[5].startsWith(GBK_PREAMBLE))
  patched.handle.collected.stdout.push(Buffer.from('d6d0cec4', 'hex'))
  patched.handle.resolveDone()
  await patched.handle.done
  assert.equal(patched.handle.collected.stdout.readFrom(0).text, '中文')

  host.dispose()
  assert.equal(Object.getOwnPropertyDescriptor(shell, 'program'), undefined)
  assert.equal(Object.getOwnPropertyDescriptor(shell, 'resolve'), undefined)
  assert.equal(Object.getOwnPropertyDescriptor(shell, 'argv'), undefined)
  assert.equal(Object.getOwnPropertyDescriptor(subprocess, 'spawn'), undefined)
  assert.deepEqual(shell.program, originalProgram)
  assert.equal(shell.resolve, originalResolve)
  assert.equal(shell.argv, originalArgv)
  assert.equal(subprocess.spawn, originalSpawn)

  // The live config still asks for a custom command + GBK, but with the patch
  // gone the shipped path runs again and no marker/Python env is injected.
  const restored = await runCommand(shell, 'Write-Output 中文')
  assert.equal(restored.spawn.argv[0], DEFAULT_PS)
  assert.ok(restored.spawn.argv[5].startsWith(UTF8_PREAMBLE))
  assert.equal(markerKeyOf(restored.spawn.env), undefined)
  assert.equal(restored.spawn.env.PYTHONIOENCODING, undefined)
  assert.equal(restored.handle.collected.stdout.readFrom, FakeCollector.prototype.readFrom)
  restored.handle.collected.stdout.push(Buffer.from('d6d0cec4', 'hex'))
  restored.handle.resolveDone()
  await restored.handle.done
  assert.notEqual(restored.handle.collected.stdout.readFrom(0).text, '中文')

  // Pre-existing own methods are restored to their original descriptors.
  const subprocess2 = new FakeSubprocess()
  const shell2 = new FakeShell(subprocess2)
  const ownResolve = function ownResolve(request) { return FakeShell.prototype.resolve.call(this, request) }
  const ownArgv = function ownArgv(spec) { return FakeShell.prototype.argv.call(this, spec) }
  const ownSpawn = function ownSpawn(spec) { return FakeSubprocess.prototype.spawn.call(this, spec) }
  shell2.resolve = ownResolve
  shell2.argv = ownArgv
  subprocess2.spawn = ownSpawn
  const ownResolveDescriptor = Object.getOwnPropertyDescriptor(shell2, 'resolve')
  const ownArgvDescriptor = Object.getOwnPropertyDescriptor(shell2, 'argv')
  const ownSpawnDescriptor = Object.getOwnPropertyDescriptor(subprocess2, 'spawn')
  const host2 = createHost({ config, shell: shell2, subprocess: subprocess2 })
  assert.notEqual(shell2.resolve, ownResolve)
  assert.notEqual(shell2.argv, ownArgv)
  assert.notEqual(subprocess2.spawn, ownSpawn)
  assert.equal((await runCommand(shell2, 'Write-Output 中文')).spawn.argv[0], 'powershell.exe')
  host2.dispose()
  assert.deepEqual(Object.getOwnPropertyDescriptor(shell2, 'resolve'), ownResolveDescriptor)
  assert.deepEqual(Object.getOwnPropertyDescriptor(shell2, 'argv'), ownArgvDescriptor)
  assert.deepEqual(Object.getOwnPropertyDescriptor(subprocess2, 'spawn'), ownSpawnDescriptor)
  assert.equal(shell2.resolve, ownResolve)
  assert.equal(shell2.argv, ownArgv)
  assert.equal(subprocess2.spawn, ownSpawn)
}

// 11. Late mount: the extension waits for shell/subprocess instead of reading
//     them once, and a service that mounts later still gets the settings.
{
  const config = resolve({
    profiles: [],
    llmTerminalCommand: 'powershell.exe',
    llmTerminalEncoding: 'gbk',
  })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess, autoInject: false })

  assert.equal(host.pending.length, 1, 'the extension must wait for shell/subprocess')
  assert.deepEqual(shell.program, { dialect: 'pwsh', executable: DEFAULT_PS })
  assert.equal(Object.getOwnPropertyDescriptor(shell, 'program'), undefined)
  assert.equal(Object.getOwnPropertyDescriptor(subprocess, 'spawn'), undefined)
  const before = await runCommand(shell, 'dir')
  assert.equal(before.spawn.argv[0], DEFAULT_PS)
  assert.equal(markerKeyOf(before.spawn.env), undefined)
  assert.equal(before.spawn.env.PYTHONIOENCODING, undefined)

  host.mount()
  assert.equal(shell.program.executable, 'powershell.exe')
  const after = await runCommand(shell, 'Write-Output 中文')
  assert.equal(after.spawn.argv[0], 'powershell.exe')
  assert.ok(after.spawn.argv[5].startsWith(GBK_PREAMBLE))
  assert.equal(markerKeyOf(after.spawn.env), undefined)
  assert.equal(after.spawn.env.PYTHONIOENCODING, 'gbk')
  after.handle.collected.stdout.push(Buffer.from('d6d0cec4', 'hex'))
  after.handle.resolveDone()
  await after.handle.done
  assert.equal(after.handle.collected.stdout.readFrom(0).text, '中文')
  host.dispose()
  assert.equal(shell.program.executable, DEFAULT_PS)
  assert.equal(Object.getOwnPropertyDescriptor(shell, 'resolve'), undefined)
}

// 12. A non-PowerShell shell is left alone: the bash executor keeps its
//     program, argv, environment, and output decoding.
{
  const config = resolve({
    profiles: [],
    llmTerminalCommand: 'powershell.exe',
    llmTerminalEncoding: 'gbk',
  })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess, { dialect: 'bash', pwshPath: 'bash' })
  const originalProgram = shell.program
  const originalResolve = shell.resolve
  const originalArgv = shell.argv
  const originalSpawn = subprocess.spawn
  const host = createHost({ config, shell, subprocess })

  assert.deepEqual(shell.program, originalProgram)
  assert.equal(shell.resolve, originalResolve)
  assert.equal(shell.argv, originalArgv)
  assert.equal(subprocess.spawn, originalSpawn)
  assert.equal(Object.getOwnPropertyDescriptor(shell, 'program'), undefined)
  assert.equal(Object.getOwnPropertyDescriptor(shell, 'resolve'), undefined)
  assert.equal(Object.getOwnPropertyDescriptor(shell, 'argv'), undefined)
  assert.equal(Object.getOwnPropertyDescriptor(subprocess, 'spawn'), undefined)
  assert.ok(host.log.some(entry => entry[0] === 'warn' && /not a PowerShell dialect/.test(String(entry[1]))))

  const run = await runCommand(shell, 'echo hi')
  assert.equal(run.spawn.argv[0], 'bash')
  assert.ok(run.spawn.argv[5].startsWith(UTF8_PREAMBLE))
  assert.equal(markerKeyOf(run.spawn.env), undefined)
  assert.equal(run.spawn.env.PYTHONIOENCODING, undefined)
  assert.equal(run.handle.collected.stdout.readFrom, FakeCollector.prototype.readFrom)
  host.dispose()

  // Missing services are handled without throwing.
  const warnings = []
  const disposer = installLlmTerminal({ get: () => undefined }, {
    readConfig: () => ({}),
    warn: (message) => { warnings.push(message) },
  })
  assert.equal(typeof disposer, 'function')
  disposer()
  assert.ok(warnings.some(message => /shell\/subprocess services are unavailable/.test(message)))
}

// 13. Duplicate installation is refused without destabilising the first one,
//     and disposing the duplicate leaves the original extension live.
{
  const config = resolve({
    profiles: [],
    llmTerminalCommand: 'powershell.exe',
    llmTerminalEncoding: 'gbk',
  })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  const host = createHost({ config, shell, subprocess })
  const host2 = createHost({ config, shell, subprocess })
  assert.ok(host2.log.some(entry => entry[0] === 'warn' && /already installed/.test(String(entry[1]))))
  assert.equal(shell.program.executable, 'powershell.exe')
  const duplicate = await runCommand(shell, 'Write-Output 中文')
  assert.equal(duplicate.spawn.argv[0], 'powershell.exe')
  duplicate.handle.collected.stdout.push(Buffer.from('d6d0cec4', 'hex'))
  duplicate.handle.resolveDone()
  await duplicate.handle.done
  assert.equal(duplicate.handle.collected.stdout.readFrom(0).text, '中文')

  host2.dispose()
  assert.equal(shell.program.executable, 'powershell.exe', 'disposing the duplicate must not unpatch the live install')
  host.dispose()
  assert.equal(shell.program.executable, DEFAULT_PS)
  assert.equal(Object.getOwnPropertyDescriptor(subprocess, 'spawn'), undefined)
}

// 14. Partial capability: without shell.argv the UTF-8 environment defaults and
//     marker stripping still work, while a GBK request safely falls back to
//     UTF-8 rather than decoding against an unrewritten UTF-8 preamble.
{
  const config = resolve({
    profiles: [],
    llmTerminalCommand: 'powershell.exe',
    llmTerminalEncoding: 'gbk',
  })
  const subprocess = new FakeSubprocess()
  const shell = new FakeShell(subprocess)
  shell.argv = undefined
  const host = createHost({ config, shell, subprocess })
  assert.equal(shell.program.executable, 'powershell.exe')
  assert.equal(shell.argv, undefined)
  assert.ok(host.log.some(entry => /shell\.argv failed/.test(String(entry[1]))))

  const spec = shell.resolve({ command: 'Write-Output 中文' })
  assert.equal(spec.env[ENCODING_MARKER], 'utf-8')
  assert.equal(spec.env.PYTHONIOENCODING, 'utf-8')
  assert.equal(spec.env.PYTHONUTF8, '1')
  const handle = shell.executeArgv(spec, ['powershell.exe', '-Command', spec.command])
  const spawn = subprocess.spawns.at(-1)
  assert.equal(markerKeyOf(spawn.env), undefined)
  assert.equal(spawn.env.PYTHONIOENCODING, 'utf-8')
  assert.equal(handle.collected.stdout.readFrom, FakeCollector.prototype.readFrom)
  assert.ok(host.log.some(entry => /falls back to UTF-8/.test(String(entry[1]))))
  host.dispose()
  delete shell.argv
  assert.equal(shell.argv, FakeShell.prototype.argv)
}

console.log('ALL LLM TERMINAL ASSERTIONS PASSED')
