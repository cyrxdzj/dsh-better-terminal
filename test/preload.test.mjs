/**
 * Local harness for the preload extension: a faithful fake of the shipped
 * terminal controller (owner maps, pending/allocations/closedIds, commit,
 * monitor/listeners, watch roster, retain/attach/close/terminal lookups) and
 * the plugin's real Host half on top of it.
 *
 * The fake follows `@deepseek-ai/dsh-api-terminal-controller` closely enough
 * that the lifecycle rules exercised here — idempotent create, closed
 * identities, capacity, owner disposal, hidden terminals under their internal
 * key — match what the running app does.
 */
import assert from 'node:assert/strict'
import { apply, Config } from '../index.js'
import { PRELOAD } from '../lib/preload.js'

const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')
const signal = new AbortController().signal

/** Resolve raw configuration the way Cordis does. */
const resolve = raw => Config['~standard'].validate(raw).value
/** Commit a raw configuration through the live volatile reference. */
const writeConfig = (ref, raw) => { ref[VOLATILE_WRITE](resolve(raw).get()) }

const sleep = ms => new Promise(done => { setTimeout(done, ms) })
const settle = (ms = 20) => sleep(ms)

/** Fake RemoteError-compatible failure. */
function remoteError(code, message) {
  return Object.assign(new Error(message), { code })
}

/**
 * Wait until an assertion callback returns a truthy value.
 * @param predicate - polls until truthy.
 * @param label - diagnostic for the timeout.
 * @param timeout - maximum wait in milliseconds.
 * @returns the truthy value.
 */
async function waitFor(predicate, label, timeout = 2500) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await predicate()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await sleep(5)
  }
}

/** Read one stream item with a timeout, so a missing frame fails fast. */
function nextWithin(iterator, label, timeout = 2500) {
  return new Promise((resolveItem, reject) => {
    const timer = setTimeout(() => { reject(new Error(`Timed out waiting for ${label}`)) }, timeout)
    if (typeof timer?.unref === 'function') timer.unref()
    iterator.next().then(
      (result) => { clearTimeout(timer); resolveItem(result) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

// ------------------------------------------------------------ fake terminal ----

/** One fake PTY with the shipped BrowserTerminal's observable surface. */
class FakeTerminal {
  static nextPid = 2000

  constructor(info) {
    this.info = info
    this.pid = FakeTerminal.nextPid
    FakeTerminal.nextPid += 1
    this.sequence = 0
    this.followers = new Set()
    this.revisions = 0
    this.stateListener = undefined
    this.retention = undefined
    this.closed = false
    this.failNextClose = false
  }

  broadcast(frame) {
    for (const follower of this.followers) follower.push(frame)
  }

  advance() { this.revisions += 1 }

  broadcastState() {
    for (const follower of this.followers) {
      follower.push({ type: 'state', info: this.info, writable: this.info.state === 'running' && !this.closed })
    }
    this.advance()
    this.stateListener?.()
  }

  setStateListener(listener) { this.stateListener = listener }

  monitor(policy, closing, closed, failed) {
    this.retention = { policy, closing, closed, failed }
  }

  async inspectActivity() { return 'idle' }

  rename(title) {
    this.info = { ...this.info, title }
    this.broadcastState()
  }

  simulateExit(exitCode = 0) {
    this.info = { ...this.info, state: 'exited', exitCode }
    this.broadcastState()
  }

  async close() {
    if (this.failNextClose) {
      this.failNextClose = false
      throw new Error('simulated terminal cleanup failure')
    }
    if (this.closed) return
    this.closed = true
    for (const follower of [...this.followers]) follower.finish()
    this.followers.clear()
  }

  async dispose() { return this.close() }

  async *retain(retainSignal) {
    if (this.closed) throw remoteError('terminal/unavailable', 'Terminal is closing or unavailable')
    yield { type: 'retained' }
    await new Promise((resolveDone) => {
      if (retainSignal.aborted) { resolveDone(); return }
      retainSignal.addEventListener('abort', resolveDone, { once: true })
    })
  }

  async *attach() {
    const queue = []
    let wake
    let finished = false
    const follower = {
      push: (frame) => {
        queue.push(frame)
        const resume = wake
        wake = undefined
        resume?.()
      },
      finish: () => {
        finished = true
        const resume = wake
        wake = undefined
        resume?.()
      },
    }
    this.followers.add(follower)
    try {
      yield {
        type: 'snapshot', sequence: this.sequence, screen: `screen-${this.pid}`,
        info: this.info, writable: this.info.state === 'running' && !this.closed,
      }
      for (;;) {
        if (queue.length > 0) {
          yield queue.shift()
          continue
        }
        if (finished || this.closed) return
        await new Promise((resolveWait) => { wake = resolveWait })
      }
    } finally {
      this.followers.delete(follower)
    }
  }
}

// ----------------------------------------------------------- fake controller ----

/** The shipped controller's owner record and lifecycle, without a real PTY. */
class FakeController {
  constructor(options = {}) {
    this.config = {
      shell: undefined,
      shellCandidates: [],
      maxTerminals: options.maxTerminals ?? 8,
      maxAgentTerminals: options.maxAgentTerminals ?? 4,
      maxCols: 500,
      maxRows: 200,
    }
    this.spawnDelayMs = options.spawnDelayMs ?? 0
    this.typertRemote = { service: this, serviceKey: 'terminalController', namespace: 'terminal' }
    this.owners = new Map()
    this.rosters = new Map()
    this.lifetime = new AbortController()
    this.cleanupErrors = []
    this.calls = []
    this.createCalls = []
    this.attachCalls = []
    this.retainCalls = []
    this.closeCalls = []
    this.shellsCalls = []
    this.openForAgentCalls = []
    this.agentSequence = 0
  }

  async shells(agent, shellsSignal) {
    this.shellsCalls.push(agent.id)
    shellsSignal?.throwIfAborted?.()
    return [
      { path: 'C:\\Windows\\pwsh.exe', name: 'pwsh.exe', args: [] },
      { path: 'C:\\Windows\\cmd.exe', name: 'cmd.exe', args: [] },
      { path: 'C:\\Windows\\nu.exe', name: 'nu.exe', args: [] },
    ]
  }

  execution(agent) {
    return {
      subprocess: agent.ctx.get('subprocess'),
      workingDirectory: agent.ctx.get('workingDirectory'),
      sandboxPolicy: agent.ctx.get('sandboxPolicy') ?? {},
    }
  }

  owner(agent) {
    let owner = this.owners.get(agent.id)
    if (owner === undefined) {
      owner = {
        lifetime: new AbortController(),
        closedIds: new Set(),
        terminals: new Map(),
        pending: new Map(),
        allocations: new Map(),
        agentPending: new Set(),
        cleanup: undefined,
      }
      this.owners.set(agent.id, owner)
      const owned = owner
      const dispose = agent.ctx.effect(() => async () => { await this.disposeOwner(agent.id, owned) }, 'terminal-controller.owner')
      owned.ownerEffectDispose = dispose
    }
    return owner
  }

  async disposeOwner(id, owner) {
    if (owner.cleanup !== undefined) return owner.cleanup
    owner.lifetime.abort(new Error('Terminal Session owner disposed'))
    owner.cleanup = (async () => {
      await Promise.allSettled(owner.pending.values())
      const results = await Promise.allSettled([
        ...[...owner.terminals.values()].map(terminal => terminal.dispose()),
        ...[...owner.allocations.values()].map(allocation => allocation.cleanup.dispose()),
      ])
      const errors = results.filter(result => result.status === 'rejected').map(result => result.reason)
      if (errors.length > 0) throw new AggregateError(errors, 'Session terminal cleanup failed')
      owner.terminals.clear()
      owner.allocations.clear()
      this.owners.delete(id)
      this.changed(id)
    })().catch((error) => { delete owner.cleanup; throw error })
    return owner.cleanup
  }

  changed(sessionId) {
    for (const listener of this.rosters.get(sessionId) ?? []) listener()
  }

  requireCapacity(owner) {
    const count = new Set([
      ...owner.terminals.keys(), ...owner.pending.keys(), ...owner.allocations.keys(),
    ]).size
    if (count >= this.config.maxTerminals) throw remoteError('terminal/limit-reached', 'Session terminal limit reached')
  }

  requireOpen(owner, id) {
    if (owner.closedIds.has(id)) throw remoteError('terminal/unavailable', 'Terminal was closed in this Session')
  }

  dimensions(cols, rows) {
    if (!Number.isSafeInteger(cols) || cols < 2 || cols > this.config.maxCols
      || !Number.isSafeInteger(rows) || rows < 1 || rows > this.config.maxRows) {
      throw new Error('Terminal dimensions exceed the configured limits')
    }
  }

  async create(agent, request, createSignal) {
    this.calls.push(['create', agent.id, request.id, request.shellPath])
    this.createCalls.push({ id: request.id, shellPath: request.shellPath })
    if (!/^[\w-]{1,128}$/u.test(request.id)) throw new Error('Invalid terminal identity')
    this.dimensions(request.cols, request.rows)
    const owner = this.owner(agent)
    if (owner.lifetime.signal.aborted) throw new Error('Terminal Session owner disposed')
    this.requireOpen(owner, request.id)
    const existing = owner.terminals.get(request.id)
    if (existing !== undefined) return existing.info
    const pending = owner.pending.get(request.id)
    if (pending !== undefined) {
      const terminal = await pending
      this.requireOpen(owner, request.id)
      return terminal.info
    }
    this.requireCapacity(owner)
    const terminal = await this.allocate(agent, owner, request.id, launchSignal => this.userLaunch(agent, request, launchSignal), createSignal)
    return terminal.info
  }

  async allocate(agent, owner, id, prepare, allocateSignal) {
    const allocation = this.spawn(agent, owner, id, prepare, AbortSignal.any([allocateSignal, this.lifetime.signal, owner.lifetime.signal]))
    owner.pending.set(id, allocation)
    try {
      const terminal = await allocation
      owner.terminals.set(id, terminal)
      owner.allocations.delete(id)
      terminal.monitor(
        this.config,
        () => { owner.closedIds.add(id) },
        () => { owner.terminals.delete(id); this.changed(agent.id) },
        (error) => { this.cleanupErrors.push(error) },
      )
      terminal.setStateListener(() => { this.changed(agent.id) })
      this.changed(agent.id)
      this.requireOpen(owner, id)
      return terminal
    } finally {
      owner.pending.delete(id)
    }
  }

  async spawn(agent, owner, id, prepare, spawnSignal) {
    const launch = await prepare(spawnSignal)
    if (this.spawnDelayMs > 0) await sleep(this.spawnDelayMs)
    spawnSignal.throwIfAborted()
    return new FakeTerminal(launch.info)
  }

  async userLaunch(agent, request, launchSignal) {
    this.calls.push(['userLaunch', agent.id, request.id, request.shellPath])
    const cwd = await this.execution(agent).workingDirectory.ensure(agent, launchSignal)
    const path = request.shellPath ?? 'C:\\Windows\\pwsh.exe'
    const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1) || path
    return {
      argv: [path],
      env: { DSH_SESSION_ID: agent.id },
      info: {
        id: request.id, shell: { path, name, args: [] }, title: name, cwd,
        cols: request.cols, rows: request.rows, state: 'running', exitCode: null, origin: 'user', control: 'user',
      },
    }
  }

  async openForAgent(agent, request, openSignal) {
    this.openForAgentCalls.push(agent.id)
    const owner = this.owner(agent)
    if (owner.lifetime.signal.aborted) throw new Error('Terminal Session owner disposed')
    this.requireCapacity(owner)
    const controlled = [...owner.terminals.values()].filter(terminal => terminal.info.origin === 'agent' && terminal.info.control === 'agent' && terminal.info.state === 'running').length
    if (controlled >= this.config.maxAgentTerminals) throw remoteError('terminal/limit-reached', 'Session Agent terminal limit reached')
    const id = `agent-${++this.agentSequence}`
    const cwd = await this.execution(agent).workingDirectory.ensure(agent, openSignal)
    const terminal = await this.allocate(agent, owner, id, async () => ({
      argv: ['agent-shell'], env: {},
      info: {
        id, shell: { path: 'agent-shell', name: 'agent-shell', args: [] }, title: request.title ?? 'Agent', cwd,
        cols: request.cols ?? 80, rows: request.rows ?? 24, state: 'running', exitCode: null, origin: 'agent', control: 'agent',
      },
    }), openSignal)
    return { id, info: terminal.info, close: () => this.close(agent, id) }
  }

  terminal(agent, id) {
    const owner = this.owners.get(agent.id)
    const terminal = owner?.terminals.get(id)
    if (terminal === undefined) throw remoteError('terminal/unavailable', 'Terminal no longer exists in this Session')
    this.requireOpen(owner, id)
    return terminal
  }

  async close(agent, id) {
    this.calls.push(['close', agent.id, id])
    this.closeCalls.push([agent.id, id])
    const owner = this.owner(agent)
    owner.closedIds.add(id)
    await owner.pending.get(id)?.catch(() => { /* create reports its own failure */ })
    const terminal = owner.terminals.get(id)
    if (terminal !== undefined) {
      await terminal.close()
      owner.terminals.delete(id)
    } else {
      const allocation = owner.allocations.get(id)
      if (allocation === undefined) return
      await allocation.cleanup.close()
      owner.allocations.delete(id)
    }
    this.changed(agent.id)
  }

  list(sessionId) {
    const owner = this.owners.get(sessionId)
    if (owner === undefined) return []
    return [...owner.terminals.values(), ...owner.allocations.values()].map(terminal => terminal.info)
  }

  retain(sessionId, id, retainSignal) {
    this.retainCalls.push([sessionId, id])
    const owner = this.owners.get(sessionId)
    const terminal = owner?.terminals.get(id)
    if (terminal === undefined || owner.closedIds.has(id) === true || owner.lifetime.signal.aborted === true) {
      throw remoteError('terminal/unavailable', 'Terminal is closing or unavailable')
    }
    return terminal.retain(retainSignal)
  }

  attach(agent, id, attachSignal) {
    this.attachCalls.push([agent.id, id])
    return this.terminal(agent, id).attach([], this.config, attachSignal)
  }

  rename(agent, id, title) {
    const trimmed = String(title).trim()
    if (trimmed.length === 0 || trimmed.length > 120) throw new Error('Terminal title must contain 1–120 characters')
    this.terminal(agent, id).rename(trimmed)
  }

  async *watch(sessionId, watchSignal) {
    const lifetime = AbortSignal.any([watchSignal, this.lifetime.signal])
    let dirty = true
    let wake
    const listener = () => { dirty = true; wake?.() }
    const listeners = this.rosters.get(sessionId) ?? new Set()
    this.rosters.set(sessionId, listeners)
    listeners.add(listener)
    lifetime.addEventListener('abort', listener, { once: true })
    try {
      while (!lifetime.aborted) {
        if (dirty) {
          dirty = false
          yield this.list(sessionId)
          continue
        }
        await new Promise((resolveWait) => { wake = resolveWait })
        wake = undefined
      }
    } finally {
      lifetime.removeEventListener('abort', listener)
      listeners.delete(listener)
      if (listeners.size === 0) this.rosters.delete(sessionId)
    }
  }

  /** Mimic the idle retention reclamation of one hidden terminal. */
  simulateRetentionReclaim(sessionId, id) {
    const owner = this.owners.get(sessionId)
    const terminal = owner?.terminals.get(id)
    if (terminal === undefined) return false
    terminal.retention?.closing?.()
    terminal.closed = true
    owner.terminals.delete(id)
    terminal.retention?.closed?.()
    return true
  }
}

// --------------------------------------------------------------- fake agent ----

class FakeAgents {
  constructor() { this.map = new Map() }
  get(id) { return this.map.get(id) }
  register(agent) { this.map.set(agent.id, agent) }
  remove(id) { this.map.delete(id) }
}

/** A live Agent with a scoped context, execution providers, and owner teardown. */
function makeAgent(agents, id, options = {}) {
  const state = {
    cwd: options.cwd ?? 'C:\\work\\demo',
    disposed: false,
    effects: [],
    resolveCalls: [],
  }
  const workingDirectory = {
    get: () => state.cwd,
    ensure: async (agent, ensureSignal) => {
      ensureSignal?.throwIfAborted?.()
      if (state.disposed) throw new Error('agent disposed')
      return state.cwd
    },
    set: (value) => { state.cwd = value },
  }
  const subprocess = {
    resolveExecutable: async (command, env, resolveSignal) => {
      resolveSignal?.throwIfAborted?.()
      state.resolveCalls.push({ command, env: env === undefined ? undefined : { ...env } })
      if (command === 'missing.exe') throw new Error('Executable "missing.exe" was not found')
      return `C:\\resolved\\${command}`
    },
  }
  const ctx = {
    get(name) {
      if (name === 'workingDirectory') return workingDirectory
      if (name === 'subprocess') return subprocess
      if (name === 'sandboxPolicy') return {}
      return undefined
    },
    fiber: {
      assertActive() { if (state.disposed) throw new Error('agent inactive') },
    },
    effect(callback, label) {
      const dispose = callback()
      state.effects.push(dispose)
      return async () => {
        const index = state.effects.indexOf(dispose)
        if (index >= 0) state.effects.splice(index, 1)
        await dispose?.()
      }
    },
  }
  return {
    id,
    session: { id, header: { cwd: state.cwd } },
    ctx,
    state,
    resolveCalls: state.resolveCalls,
    setCwd(value) { state.cwd = value },
    workingDirectory,
    async dispose() {
      if (state.disposed) return
      state.disposed = true
      agents.remove(id)
      for (const dispose of [...state.effects].reverse()) {
        try { await dispose?.() } catch (error) { /* owner cleanup is best-effort in this fake */ state.disposeError = error }
      }
      state.effects.length = 0
    },
  }
}

// ------------------------------------------------------------------ harness ----

function makeContext(controller, agents, effects, log) {
  const injected = {
    get(name) {
      if (name === 'terminalController') return controller
      if (name === 'agents') return agents
      return undefined
    },
    effect(callback, label) { effects.push({ label, dispose: callback() }) },
  }
  return {
    logger: {
      warn: (...args) => { log.push(['warn', ...args]) },
      info: (...args) => { log.push(['info', ...args]) },
    },
    fiber: { id: 'preload-test-fiber' },
    effect(callback, label) { effects.push({ label, dispose: callback() }) },
    inject(names, callback) {
      if (names.includes('settings')) {
        callback({
          effect: (cb) => { effects.push({ label: 'settings-policy', dispose: cb() }) },
          settings: { configure: () => () => {} },
        })
      }
      if (names.includes('terminalController')) callback(injected)
    },
    get(name) { return injected.get(name) },
  }
}

/**
 * Install one fresh Harness: fake controller, agents, context, and the real
 * plugin Host half. The body receives the harness; disposal is automatic.
 * @param raw - raw plugin configuration.
 * @param body - scenario.
 */
async function withHarness(raw, body) {
  const controller = new FakeController(raw.controller ?? {})
  const agents = new FakeAgents()
  const effects = []
  const log = []
  const ctx = makeContext(controller, agents, effects, log)
  const config = resolve({ palette: 'none', ...raw.config })
  const prototype = Object.getPrototypeOf(controller)
  const originalsBefore = {}
  for (const name of ['shells', 'userLaunch', 'terminal', 'create', 'close', 'list', 'retain', 'attach', 'watch', 'openForAgent']) {
    originalsBefore[name] = prototype[name]
  }
  apply(ctx, config)
  const manager = controller[PRELOAD]
  assert.ok(manager !== undefined, 'the preload manager must be installed')
  let disposed = false
  const harness = {
    controller,
    agents,
    ctx,
    config,
    manager,
    log,
    originalsBefore,
    prototype,
    owner: id => controller.owners.get(id),
    inspect: id => manager.inspect(id),
    save: next => writeConfig(config, { ...config.get(), ...next }),
    addAgent: (id, options) => {
      const agent = makeAgent(agents, id, options)
      agents.register(agent)
      return agent
    },
    async dispose() {
      if (disposed) return
      disposed = true
      for (const effect of effects.splice(0).reverse()) {
        try { await effect.dispose?.() } catch (error) { throw error }
      }
    },
  }
  try {
    await body(harness)
  } finally {
    await harness.dispose()
  }
}

/** Find the ready, untaken hidden terminal for a profile. */
async function waitStandby(h, sessionId, profileId, options = {}) {
  return waitFor(() => {
    const inspect = h.manager.inspect(sessionId)
    const owner = h.owner(sessionId)
    if (inspect === undefined || owner === undefined) return undefined
    if (profileId !== undefined) {
      const entry = inspect.entries.find(candidate => candidate.profileId === profileId
        && candidate.ready
        && candidate.hiddenId !== options.notId
        && !inspect.aliases.some(alias => alias.hiddenId === candidate.hiddenId))
      if (entry === undefined) return undefined
      const terminal = owner.terminals.get(entry.hiddenId)
      if (terminal !== undefined && terminal.info.state === 'running') return { hiddenId: entry.hiddenId, terminal, inspect, owner }
      return undefined
    }
    for (const hiddenId of inspect.hiddenIds) {
      if (options.notId !== undefined && hiddenId === options.notId) continue
      if (inspect.aliases.some(alias => alias.hiddenId === hiddenId)) continue
      const terminal = owner.terminals.get(hiddenId)
      if (terminal !== undefined && terminal.info.state === 'running') return { hiddenId, terminal, inspect, owner }
    }
    return undefined
  }, `a ready standby for ${profileId ?? 'profile'} in ${sessionId}`, options.timeout)
}

/** Wait until no untaken hidden terminal remains (and no pending preload). */
async function waitNoStandby(h, sessionId, profileId, options = {}) {
  await waitFor(() => {
    const inspect = h.manager.inspect(sessionId)
    if (inspect === undefined) return true
    const owner = h.owner(sessionId)
    const standbys = inspect.hiddenIds.filter((hiddenId) => {
      if (inspect.aliases.some(alias => alias.hiddenId === hiddenId)) return false
      return owner?.terminals.has(hiddenId) === true || owner?.pending.has(hiddenId) === true
    })
    if (standbys.length > 0) return false
    if (profileId !== undefined && inspect.profileIds.includes(profileId)) return false
    return true
  }, `no standby for ${profileId ?? 'profile'} in ${sessionId}`, options.timeout)
}

/** Terminal keys currently in the Session owner. */
function ownerKeys(h, sessionId) {
  return [...(h.owner(sessionId)?.terminals.keys() ?? [])]
}

/** The visible terminal ids the plugin reports for a Session. */
function listedIds(h, sessionId) {
  return h.controller.list(sessionId).map(info => info.id)
}

const SHELL = { id: 'shell', name: 'Shell', command: 'pwsh.exe', args: ['-NoLogo'], env: { FOO: 'bar' } }
const CMD = { id: 'cmd', name: 'CMD', command: 'cmd.exe', args: [], env: {} }

// ============================================================================
// 1. none (the default): no hidden terminal is ever started
// ============================================================================

await withHarness({
  config: {
    profiles: [{ ...SHELL, preload: 'none' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-none')
  await h.controller.shells(agent, signal)
  await settle()
  await h.manager.reconcileNow()
  assert.equal(h.owner('s-none'), undefined, 'none must not create an owner just to preload')
  assert.equal(h.manager.inspect('s-none').hiddenIds.length, 0)

  const info = await h.controller.create(agent, { id: 'none-1', cols: 80, rows: 24 }, signal)
  assert.equal(info.id, 'none-1')
  assert.equal(info.shell.path, 'bt:shell')
  assert.deepEqual(listedIds(h, 's-none'), ['none-1'])
  assert.equal(h.manager.inspect('s-none').hiddenIds.length, 0)
  assert.equal(h.manager.inspect('s-none').aliases.length, 0)
  console.log('  ok: none mode starts no hidden terminal')
})

// ============================================================================
// 2. on-demand: standby while none is visible; takeover reuses the PTY; no
//    standby while a terminal exists; the last close prepares a new one.
//    Also checks watch activation and hidden terminals never reaching list/watch.
// ============================================================================

await withHarness({
  config: {
    profiles: [{ ...SHELL, preload: 'on-demand' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-od')
  const watchAbort = new AbortController()
  const roster = h.controller.watch('s-od', watchAbort.signal)[Symbol.asyncIterator]()
  const firstRoster = await nextWithin(roster, 'initial watch frame')
  assert.deepEqual(firstRoster.value, [], 'watch starts with an empty list; watch itself activates the Session')

  const initial = await waitStandby(h, 's-od', 'shell')
  assert.equal(initial.owner.terminals.size, 1, 'the hidden terminal sits in owner.terminals under its internal id')
  assert.ok(initial.hiddenId.startsWith('bt-preload-'))
  assert.equal(initial.terminal.info.shell.path, 'bt:shell')
  assert.equal(initial.terminal.info.id, initial.hiddenId)
  assert.deepEqual(listedIds(h, 's-od'), [], 'an untaken hidden terminal must not appear in list()')

  const afterHidden = await nextWithin(roster, 'watch frame after hidden commit')
  assert.deepEqual(afterHidden.value, [], 'an untaken hidden terminal must not appear in watch()')

  // The create reuses the hidden PTY through an alias; the owner key stays hidden.
  const taken = await h.controller.create(agent, { id: 'od-1', shellPath: 'bt:shell', cols: 80, rows: 24 }, signal)
  assert.equal(taken.id, 'od-1')
  assert.equal(taken.shell.path, 'bt:shell')
  assert.equal(h.owner('s-od').terminals.has(initial.hiddenId), true, 'the hidden owner key is preserved')
  assert.equal(h.owner('s-od').terminals.get(initial.hiddenId), initial.terminal, 'the same PTY/process is reused')
  assert.equal(h.owner('s-od').terminals.has('od-1'), false, 'the requested id is an alias, not a second terminal')
  const aliases = h.manager.inspect('s-od').aliases
  assert.deepEqual(aliases.map(alias => [alias.requestedId, alias.hiddenId, alias.profileId]), [['od-1', initial.hiddenId, 'shell']])
  assert.deepEqual(listedIds(h, 's-od'), ['od-1'])
  assert.deepEqual((await nextWithin(roster, 'watch frame after takeover')).value.map(info => info.id), ['od-1'])

  // on-demand: with a visible terminal open, no new standby is prepared.
  await h.manager.reconcileNow()
  await settle()
  assert.equal(h.manager.inspect('s-od').profileIds.length, 0)
  assert.equal(h.owner('s-od').terminals.size, 1)

  // A second create of the same type falls back to the shipped allocation.
  const second = await h.controller.create(agent, { id: 'od-2', shellPath: 'bt:shell', cols: 80, rows: 24 }, signal)
  assert.equal(second.id, 'od-2')
  assert.equal(h.owner('s-od').terminals.has('od-2'), true)
  assert.equal(h.owner('s-od').terminals.size, 2)
  await h.manager.reconcileNow()
  assert.equal(h.manager.inspect('s-od').profileIds.length, 0, 'two visible terminals: still no standby')

  // Closing one leaves the other: still no standby.
  await h.controller.close(agent, 'od-1')
  await settle()
  await h.manager.reconcileNow()
  assert.equal(h.manager.inspect('s-od').profileIds.length, 0)
  assert.equal(h.owner('s-od').terminals.size, 1)

  // Closing the last one prepares a new hidden standby.
  await h.controller.close(agent, 'od-2')
  const standby = await waitStandby(h, 's-od', 'shell')
  assert.equal(h.owner('s-od').terminals.size, 1)
  assert.notEqual(standby.hiddenId, initial.hiddenId)
  assert.deepEqual(listedIds(h, 's-od'), [])
  assert.equal(h.manager.inspect('s-od').aliases.length, 0)

  watchAbort.abort()
  await roster.return?.()
  console.log('  ok: on-demand standby, takeover, no-standby-while-visible, replenish after last close, hidden filtered from list/watch')
})

// ============================================================================
// 3. always: takeover reuses the hidden PTY and immediately replenishes;
//    attach snapshot/state frames and retain calls use the requested identity.
// ============================================================================

await withHarness({
  config: {
    profiles: [{ ...SHELL, preload: 'always' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-al')
  await h.controller.shells(agent, signal)
  const initial = await waitStandby(h, 's-al', 'shell')
  const oldPid = initial.terminal.pid

  // No shellPath: the request matches the configured default profile.
  const info = await h.controller.create(agent, { id: 'al-1', cols: 90, rows: 30 }, signal)
  assert.equal(info.id, 'al-1')
  assert.equal(info.shell.path, 'bt:shell')
  assert.equal(info.title, 'Shell')
  assert.equal(info.cols, 80, 'the hidden terminal keeps its preallocated dimensions until resized')
  assert.equal(h.owner('s-al').terminals.get(initial.hiddenId), initial.terminal)
  assert.equal(h.owner('s-al').terminals.has('al-1'), false)
  assert.equal(h.manager.inspect('s-al').aliases[0].requestedId, 'al-1')

  // attach(): the original lookup sees the hidden id; frames are rewritten.
  const attachAbort = new AbortController()
  const attachment = h.controller.attach(agent, 'al-1', attachAbort.signal)[Symbol.asyncIterator]()
  const snapshot = await nextWithin(attachment, 'attach snapshot')
  assert.equal(snapshot.value.type, 'snapshot')
  assert.equal(snapshot.value.info.id, 'al-1', 'snapshot info must carry the requested identity')
  assert.equal(snapshot.value.info.title, 'Shell')
  assert.deepEqual(h.controller.attachCalls.at(-1), ['s-al', initial.hiddenId], 'the original attach is called with the hidden id')

  // rename() goes through the translated terminal lookup and the state frame is rewritten.
  h.controller.rename(agent, 'al-1', 'Renamed')
  const stateFrame = await nextWithin(attachment, 'attach state frame')
  assert.equal(stateFrame.value.type, 'state')
  assert.equal(stateFrame.value.info.id, 'al-1', 'state frames must carry the requested identity')
  assert.equal(stateFrame.value.info.title, 'Renamed')
  assert.equal(initial.terminal.info.title, 'Renamed', 'the rename reached the hidden BrowserTerminal')
  assert.deepEqual(h.controller.list('s-al').map(entry => entry.id), ['al-1'])

  // retain() is translated too, and its stream is unchanged.
  const retainAbort = new AbortController()
  const retainedIt = h.controller.retain('s-al', 'al-1', retainAbort.signal)[Symbol.asyncIterator]()
  const retained = await nextWithin(retainedIt, 'retain acknowledgement')
  assert.deepEqual(retained.value, { type: 'retained' })
  assert.deepEqual(h.controller.retainCalls.at(-1), ['s-al', initial.hiddenId], 'the original retain is called with the hidden id')
  retainAbort.abort()
  await retainedIt.return?.()

  // always: a replacement standby is prepared immediately after the takeover.
  const replacement = await waitStandby(h, 's-al', 'shell', { notId: initial.hiddenId })
  assert.equal(h.owner('s-al').terminals.size, 2, 'one taken terminal + one new standby')
  assert.notEqual(replacement.hiddenId, initial.hiddenId)
  assert.equal(replacement.terminal.info.shell.path, 'bt:shell')
  assert.notEqual(replacement.terminal.pid, oldPid, 'the replacement is a genuinely new PTY')

  // A stale bt: identity resolves to the default profile and takes the default standby.
  const stale = await h.controller.create(agent, { id: 'al-stale', shellPath: 'bt:missing-profile', cols: 80, rows: 24 }, signal)
  assert.equal(stale.id, 'al-stale')
  assert.equal(stale.shell.path, 'bt:shell', 'the stale bt: identity falls back to the default profile')
  assert.equal(h.manager.inspect('s-al').aliases.find(alias => alias.requestedId === 'al-stale')?.hiddenId, replacement.hiddenId)
  const third = await waitStandby(h, 's-al', 'shell', { notId: replacement.hiddenId })
  assert.notEqual(third.hiddenId, replacement.hiddenId)

  // Closing the first taken identity removes only its alias and PTY; standbys stay.
  await h.controller.close(agent, 'al-1')
  assert.equal(h.owner('s-al').terminals.has(initial.hiddenId), false)
  assert.equal(h.owner('s-al').terminals.has('al-1'), false)
  assert.equal(h.owner('s-al').closedIds.has(initial.hiddenId), true)
  assert.equal(h.owner('s-al').closedIds.has('al-1'), true, 'the requested identity stays closed like a shipped identity')
  assert.equal(h.manager.inspect('s-al').aliases.some(alias => alias.requestedId === 'al-1'), false)
  assert.equal(h.owner('s-al').terminals.size, 2, 'the other taken terminal (al-stale) and its standby survive closing al-1')
  // Repeated close succeeds, like the shipped close.
  await h.controller.close(agent, 'al-1')

  // A closed requested identity cannot be reused by create (shipped closed-id rule).
  await assert.rejects(
    () => h.controller.create(agent, { id: 'al-1', cols: 80, rows: 24 }, signal),
    error => error?.code === 'terminal/unavailable',
  )

  await attachment.return?.()
  attachAbort.abort()
  console.log('  ok: always mode reuses the PTY, replenishes immediately, rewrites attach/state ids, translates retain, honours stale bt: and closed ids')
})

// ============================================================================
// 4. close failure keeps the alias for retry; removing the alias only on success
// ============================================================================

await withHarness({
  config: {
    profiles: [{ ...SHELL, preload: 'always' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-retry')
  await h.controller.shells(agent, signal)
  const initial = await waitStandby(h, 's-retry', 'shell')
  await h.controller.create(agent, { id: 'retry-1', cols: 80, rows: 24 }, signal)
  initial.terminal.failNextClose = true

  await assert.rejects(() => h.controller.close(agent, 'retry-1'), /simulated terminal cleanup failure/)
  assert.equal(h.manager.inspect('s-retry').aliases.length, 1, 'a failed close must keep the alias for retry')
  assert.equal(h.owner('s-retry').terminals.has(initial.hiddenId), true)
  assert.equal(h.owner('s-retry').closedIds.has('retry-1'), true, 'a close intent closes the requested id up front')
  await assert.rejects(
    () => h.controller.create(agent, { id: 'retry-1', cols: 80, rows: 24 }, signal),
    error => error?.code === 'terminal/unavailable',
  )

  await h.controller.close(agent, 'retry-1')
  assert.equal(h.manager.inspect('s-retry').aliases.length, 0, 'a successful retry drops the alias')
  assert.equal(h.owner('s-retry').terminals.has(initial.hiddenId), false)
  assert.equal(h.owner('s-retry').closedIds.has('retry-1'), true)
  console.log('  ok: alias survives a failed close and is removed only after a successful retry')
})

// ============================================================================
// 5. cwd and profile changes rebuild; hidden exit and idle retention reclaim
//    are noticed by reconcile.
// ============================================================================

await withHarness({
  config: {
    profiles: [{ ...SHELL, preload: 'always' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-rebuild')
  await h.controller.shells(agent, signal)
  const first = await waitStandby(h, 's-rebuild', 'shell')
  assert.equal(first.terminal.info.cwd, 'C:\\work\\demo')

  // cwd change: never reuse a terminal prepared for the old directory.
  agent.setCwd('C:\\work\\other')
  await h.manager.reconcileNow()
  const moved = await waitStandby(h, 's-rebuild', 'shell', { notId: first.hiddenId })
  assert.equal(first.terminal.closed, true, 'the old hidden terminal is closed')
  assert.equal(h.owner('s-rebuild').terminals.has(first.hiddenId), false)
  assert.equal(moved.terminal.info.cwd, 'C:\\work\\other')
  assert.equal(h.owner('s-rebuild').terminals.size, 1)

  // profile change: signature changes rebuild the hidden terminal with the new argv/env.
  h.save({
    profiles: [{ ...SHELL, args: ['-NoLogo', '-NewArg'], env: { FOO: 'baz', EXTRA: '1' }, preload: 'always' }],
    defaultProfileId: 'shell',
  })
  await h.manager.reconcileNow()
  const rebuilt = await waitStandby(h, 's-rebuild', 'shell', { notId: moved.hiddenId })
  assert.equal(moved.terminal.closed, true)
  assert.deepEqual(rebuilt.terminal.info.shell.args, ['-NoLogo', '-NewArg'])
  const resolveCall = agent.resolveCalls.at(-1)
  assert.equal(resolveCall.command, 'pwsh.exe')
  assert.equal(resolveCall.env.FOO, 'baz')
  assert.equal(resolveCall.env.EXTRA, '1')
  assert.equal(h.owner('s-rebuild').terminals.size, 1)

  // The idle retention reclaims the hidden terminal: reconcile builds another.
  assert.equal(h.controller.simulateRetentionReclaim('s-rebuild', rebuilt.hiddenId), true)
  assert.equal(h.owner('s-rebuild').terminals.has(rebuilt.hiddenId), false)
  await h.manager.reconcileNow()
  const afterReclaim = await waitStandby(h, 's-rebuild', 'shell', { notId: rebuilt.hiddenId })
  assert.equal(afterReclaim.terminal.closed, false)
  assert.equal(h.owner('s-rebuild').terminals.size, 1)

  // A hidden process that exited is retired and replaced.
  afterReclaim.terminal.simulateExit(0)
  await h.manager.reconcileNow()
  const afterExit = await waitStandby(h, 's-rebuild', 'shell', { notId: afterReclaim.hiddenId })
  assert.equal(afterReclaim.terminal.closed, true)
  assert.equal(h.owner('s-rebuild').terminals.has(afterReclaim.hiddenId), false)
  assert.equal(afterExit.terminal.info.state, 'running')
  console.log('  ok: cwd/profile changes rebuild, and retention reclaim / hidden exit are reconciled')
})

// ============================================================================
// 6. live configuration switches, including the timer path; deleting a profile
//    leaves already taken-over terminals alone.
// ============================================================================

await withHarness({
  config: {
    profiles: [{ ...SHELL, preload: 'always' }, { ...CMD, preload: 'on-demand' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-live')
  await h.controller.shells(agent, signal)
  const shellStandby = await waitStandby(h, 's-live', 'shell')
  const cmdStandby = await waitStandby(h, 's-live', 'cmd')
  assert.equal(h.owner('s-live').terminals.size, 2)

  // Switch shell to none through the live config: the unref'd timer reconciles
  // it without any explicit call.
  h.save({
    profiles: [{ ...SHELL, preload: 'none' }, { ...CMD, preload: 'on-demand' }],
    defaultProfileId: 'shell',
  })
  await waitFor(() => {
    const inspect = h.manager.inspect('s-live')
    const owner = h.owner('s-live')
    return inspect !== undefined
      && !inspect.profileIds.includes('shell')
      && owner.terminals.has(shellStandby.hiddenId) === false
  }, 'the reconcile timer to retire the shell standby', 3000)
  assert.equal(shellStandby.terminal.closed, true)
  assert.equal(h.owner('s-live').terminals.has(cmdStandby.hiddenId), true, 'other profiles are untouched')

  // Switch cmd from on-demand to always and back through explicit reconcile.
  h.save({
    profiles: [{ ...SHELL, preload: 'none' }, { ...CMD, preload: 'always' }],
    defaultProfileId: 'shell',
  })
  await h.manager.reconcileNow()
  assert.equal(h.manager.inspect('s-live').profileIds.includes('cmd'), true)
  assert.equal(h.owner('s-live').terminals.has(cmdStandby.hiddenId), true, 'an existing standby can serve unchanged launch fields under always')

  // Disabling the profile closes its standby.
  h.save({
    profiles: [{ ...SHELL, preload: 'none' }, { ...CMD, preload: 'always', enabled: false }],
    defaultProfileId: 'shell',
  })
  await h.manager.reconcileNow()
  await waitNoStandby(h, 's-live', 'cmd')
  assert.equal(h.owner('s-live').terminals.has(cmdStandby.hiddenId), false)

  // Re-enable with always, take over the standby, then delete the profile:
  // the taken terminal must stay attached and listed.
  h.save({
    profiles: [{ ...CMD, preload: 'always' }],
    defaultProfileId: 'cmd',
  })
  await h.manager.reconcileNow()
  const cmdAgain = await waitStandby(h, 's-live', 'cmd')
  const taken = await h.controller.create(agent, { id: 'live-taken', cols: 80, rows: 24 }, signal)
  assert.equal(taken.id, 'live-taken')
  assert.equal(taken.shell.path, 'bt:cmd')
  assert.equal(h.owner('s-live').terminals.get(cmdAgain.hiddenId)?.info.shell.path, 'bt:cmd')
  h.save({ profiles: [], defaultProfileId: '' })
  await h.manager.reconcileNow()
  await settle(40)
  assert.equal(h.owner('s-live').terminals.has(cmdAgain.hiddenId), true, 'a taken-over terminal is not closed when its profile is deleted')
  assert.deepEqual(listedIds(h, 's-live'), ['live-taken'])
  const remaining = h.owner('s-live').terminals.get(cmdAgain.hiddenId)
  assert.ok(remaining !== undefined)
  assert.equal(h.manager.inspect('s-live').profileIds.length, 0, 'no standby is prepared for a deleted profile')
  // attach still works after the profile is gone.
  const attachment = h.controller.attach(agent, 'live-taken', signal)[Symbol.asyncIterator]()
  const snapshot = await nextWithin(attachment, 'attach after profile deletion')
  assert.equal(snapshot.value.info.id, 'live-taken')
  assert.equal(snapshot.value.info.shell.path, 'bt:cmd')
  await attachment.return?.()
  // closing it removes the last terminal; nothing is preloaded afterwards.
  await h.controller.close(agent, 'live-taken')
  assert.equal(h.owner('s-live').terminals.size, 0)
  assert.equal(h.manager.inspect('s-live').profileIds.length, 0)
  console.log('  ok: live config switches (timer and explicit), profile deletion keeps taken terminals, no preload for deleted/disabled profiles')
})

// ============================================================================
// 7. capacity: hidden terminals count against maxTerminals, no preload beyond
//    the quota, and a user/agent terminal retires a standby instead of failing.
// ============================================================================

await withHarness({
  controller: { maxTerminals: 1 },
  config: {
    profiles: [{ ...SHELL, preload: 'always' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-cap1')
  await h.controller.shells(agent, signal)
  const standby = await waitStandby(h, 's-cap1', 'shell')
  assert.equal(h.owner('s-cap1').terminals.size, 1)

  // Taking over keeps one terminal: no room for a replacement in the same quota.
  const taken = await h.controller.create(agent, { id: 'cap1-1', cols: 80, rows: 24 }, signal)
  assert.equal(taken.id, 'cap1-1')
  await settle(30)
  await h.manager.reconcileNow()
  assert.equal(h.owner('s-cap1').terminals.size, 1, 'no extra preload beyond maxTerminals')
  assert.equal(h.manager.inspect('s-cap1').profileIds.length, 0)
  assert.deepEqual(listedIds(h, 's-cap1'), ['cap1-1'])

  // A native create while the quota is genuinely full still fails natively.
  await assert.rejects(
    () => h.controller.create(agent, { id: 'cap1-native', shellPath: 'C:\\Windows\\cmd.exe', cols: 80, rows: 24 }, signal),
    error => error?.code === 'terminal/limit-reached',
  )

  // Closing the taken terminal frees the slot for the standby again.
  await h.controller.close(agent, 'cap1-1')
  const again = await waitStandby(h, 's-cap1', 'shell')
  assert.notEqual(again.hiddenId, standby.hiddenId)
  assert.equal(h.owner('s-cap1').terminals.size, 1)
  console.log('  ok: maxTerminals=1 degrades preload without bypassing the quota')
})

await withHarness({
  controller: { maxTerminals: 1 },
  config: {
    profiles: [{ ...SHELL, preload: 'always' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-evict')
  await h.controller.shells(agent, signal)
  const standby = await waitStandby(h, 's-evict', 'shell')

  // A native terminal would otherwise fail on the quota; the unclaimed standby
  // is retired to make room.
  const native = await h.controller.create(agent, { id: 'evict-native', shellPath: 'C:\\Windows\\cmd.exe', cols: 80, rows: 24 }, signal)
  assert.equal(native.id, 'evict-native')
  assert.equal(native.shell.path, 'C:\\Windows\\cmd.exe')
  assert.equal(standby.terminal.closed, true, 'the unclaimed standby was retired for the user terminal')
  assert.equal(h.owner('s-evict').terminals.has(standby.hiddenId), false)
  assert.deepEqual(listedIds(h, 's-evict'), ['evict-native'])
  await h.manager.reconcileNow()
  assert.equal(h.owner('s-evict').terminals.size, 1, 'no standby while the quota is full')

  // Closing the native terminal lets the standby come back.
  await h.controller.close(agent, 'evict-native')
  await waitStandby(h, 's-evict', 'shell')

  // An Agent terminal gets the same consideration.
  const agentTerminal = await h.controller.openForAgent(agent, { title: 'Agent', cols: 80, rows: 24 }, signal)
  assert.ok(agentTerminal.id.startsWith('agent-'))
  assert.equal(h.owner('s-evict').terminals.size, 1)
  assert.equal(h.manager.inspect('s-evict').profileIds.length, 0)
  console.log('  ok: a user/agent terminal retires an unclaimed standby instead of failing the quota')
})

await withHarness({
  controller: { maxTerminals: 2 },
  config: {
    profiles: [{ ...SHELL, preload: 'always' }, { ...CMD, preload: 'always' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-cap2')
  // The native terminal occupies one of the two slots before preloading starts.
  const native = await h.controller.create(agent, { id: 'cap2-native', shellPath: 'C:\\Windows\\cd.exe', cols: 80, rows: 24 }, signal)
  assert.equal(native.id, 'cap2-native')
  await waitFor(() => {
    const inspect = h.manager.inspect('s-cap2')
    const owner = h.owner('s-cap2')
    return inspect !== undefined && owner.terminals.size === 2 && inspect.profileIds.length === 1
  }, 'one standby filling the second slot')
  assert.deepEqual(h.manager.inspect('s-cap2').profileIds, ['shell'], 'only the first profile fits the remaining slot')
  assert.equal(h.owner('s-cap2').terminals.size, 2)

  // Free the slot: reconcile retries the profile that was skipped.
  await h.controller.close(agent, 'cap2-native')
  await waitFor(() => {
    const inspect = h.manager.inspect('s-cap2')
    const owner = h.owner('s-cap2')
    return inspect !== undefined && owner.terminals.size === 2 && inspect.profileIds.length === 2
  }, 'the skipped profile to be prepared after capacity became available')
  assert.deepEqual([...h.manager.inspect('s-cap2').profileIds].sort(), ['cmd', 'shell'])
  console.log('  ok: profiles that did not fit are retried after capacity frees up')
})

// ============================================================================
// 8. unload: aliases are migrated back to requested ids, hidden terminals are
//    closed, taken-over terminals survive, and every prototype method returns.
// ============================================================================

await withHarness({
  config: {
    profiles: [{ ...SHELL, preload: 'always' }, { ...CMD, preload: 'on-demand' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-unload')
  await h.controller.shells(agent, signal)
  const shellStandby = await waitStandby(h, 's-unload', 'shell')
  const cmdStandby = await waitStandby(h, 's-unload', 'cmd')

  const taken = await h.controller.create(agent, { id: 'unload-taken', cols: 80, rows: 24 }, signal)
  assert.equal(taken.id, 'unload-taken')
  const takenHiddenId = shellStandby.hiddenId
  const takenTerminal = shellStandby.terminal
  const replacement = await waitStandby(h, 's-unload', 'shell', { notId: takenHiddenId })
  assert.equal(h.owner('s-unload').terminals.size, 3, 'taken shell + replacement shell standby + cmd standby')

  // Unload while the taken terminal is alive.
  await h.dispose()

  // Taken-over terminal: moved to the requested key, still running, metadata rewritten.
  assert.equal(h.owner('s-unload').terminals.get('unload-taken'), takenTerminal, 'the taken terminal moved to its requested key')
  assert.equal(h.owner('s-unload').terminals.has(takenHiddenId), false)
  assert.equal(takenTerminal.closed, false, 'unload must not kill a terminal the person took over')
  assert.equal(takenTerminal.info.id, 'unload-taken')
  assert.equal(h.owner('s-unload').closedIds.has('unload-taken'), false)
  // Hidden standbys are closed and removed.
  assert.equal(replacement.terminal.closed, true)
  assert.equal(cmdStandby.terminal.closed, true)
  assert.equal(h.owner('s-unload').terminals.has(replacement.hiddenId), false)
  assert.equal(h.owner('s-unload').terminals.has(cmdStandby.hiddenId), false)
  assert.deepEqual(ownerKeys(h, 's-unload'), ['unload-taken'])
  assert.deepEqual(h.controller.list('s-unload').map(info => info.id), ['unload-taken'])

  // Every wrapped prototype method is restored.
  for (const [name, original] of Object.entries(h.originalsBefore)) {
    assert.equal(h.prototype[name], original, `${name}() must be restored on unload`)
  }
  assert.equal(h.prototype[PRELOAD], undefined, 'the diagnostic handle is removed on unload')

  // The shipped methods work against the migrated identity.
  const shellsAfter = await h.controller.shells(agent, signal)
  assert.equal(shellsAfter[0].path, 'C:\\Windows\\pwsh.exe', 'profile shells are gone after unload')
  const attachment = h.controller.attach(agent, 'unload-taken', signal)[Symbol.asyncIterator]()
  const snapshot = await nextWithin(attachment, 'original attach after unload')
  assert.equal(snapshot.value.type, 'snapshot')
  assert.equal(snapshot.value.info.id, 'unload-taken')
  await attachment.return?.()
  h.controller.rename(agent, 'unload-taken', 'After unload')
  assert.equal(takenTerminal.info.title, 'After unload')
  await h.controller.close(agent, 'unload-taken')
  assert.equal(h.owner('s-unload').terminals.size, 0)
  assert.equal(takenTerminal.closed, true)
  console.log('  ok: unload migrates aliases, closes hidden standbys, preserves taken terminals, restores all methods')
})

// ============================================================================
// 9. Session owner disposal: the owner teardown kills terminals and the
//    preload bookkeeping is dropped without starting replacements.
// ============================================================================

await withHarness({
  config: {
    profiles: [{ ...SHELL, preload: 'always' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-gone')
  await h.controller.shells(agent, signal)
  const standby = await waitStandby(h, 's-gone', 'shell')
  await h.controller.create(agent, { id: 'gone-1', cols: 80, rows: 24 }, signal)
  const replacement = await waitStandby(h, 's-gone', 'shell', { notId: standby.hiddenId })
  assert.equal(h.owner('s-gone').terminals.size, 2)

  await agent.dispose()
  assert.equal(h.controller.owners.has('s-gone'), false, 'the controller disposed the Session owner')
  assert.equal(standby.terminal.closed, true)
  assert.equal(replacement.terminal.closed, true)
  assert.equal(h.agents.get('s-gone'), undefined)

  await h.manager.reconcileNow()
  assert.equal(h.manager.inspect('s-gone'), undefined, 'the preload state is dropped with the owner')
  assert.equal(h.controller.owners.has('s-gone'), false, 'reconcile must not recreate an owner for a dead Session')
  const createsBefore = h.controller.createCalls.length
  await settle(40)
  await h.manager.reconcileNow()
  assert.equal(h.controller.createCalls.length, createsBefore, 'no background create may run after the owner is gone')
  console.log('  ok: owner disposal clears hidden terminals and preload state; no replacement is started')
})

// ============================================================================
// 10. a failed preload never fails normal terminal creation; retries back off
//     and recover when the profile is fixed.
// ============================================================================

await withHarness({
  config: {
    profiles: [
      { id: 'broken', name: 'Broken', command: 'missing.exe', args: [], env: {}, preload: 'always' },
      { id: 'good', name: 'Good', command: 'pwsh.exe', args: [], env: {}, preload: 'none' },
    ],
    defaultProfileId: 'good',
  },
}, async (h) => {
  const agent = h.addAgent('s-broken')
  await h.controller.shells(agent, signal)
  await waitFor(() => h.manager.inspect('s-broken')?.failures.includes('broken') === true, 'the broken preload to fail')
  assert.equal(h.owner('s-broken').terminals.size, 0)
  assert.ok(h.log.some(([level, message]) => level === 'warn' && /Broken/.test(String(message))), 'the first failure is reported once')

  // Normal creation (the configured default and a discovered shell) still works.
  const good = await h.controller.create(agent, { id: 'good-1', cols: 80, rows: 24 }, signal)
  assert.equal(good.id, 'good-1')
  assert.equal(good.shell.path, 'bt:good')
  const native = await h.controller.create(agent, { id: 'good-native', shellPath: 'C:\\Windows\\cmd.exe', cols: 80, rows: 24 }, signal)
  assert.equal(native.id, 'good-native')
  assert.equal(native.shell.path, 'C:\\Windows\\cmd.exe')
  assert.equal(good.id !== native.id, true)

  // A failure is not retried on every reconcile tick: backoff skips attempts.
  const brokenAttempts = () => h.controller.createCalls.filter(call => call.shellPath === 'bt:broken').length
  const attemptsAfterFailure = brokenAttempts()
  await h.manager.reconcileNow()
  await h.manager.reconcileNow()
  assert.equal(brokenAttempts(), attemptsAfterFailure, 'the failed profile waits for its backoff before another attempt')
  assert.equal(h.owner('s-broken').terminals.has('good-1'), true)
  assert.equal(h.owner('s-broken').terminals.has('good-native'), true)

  // Fixing the profile rebuilds the preload on the next reconcile.
  h.save({
    profiles: [
      { id: 'broken', name: 'Broken', command: 'pwsh.exe', args: [], env: {}, preload: 'always' },
      { id: 'good', name: 'Good', command: 'pwsh.exe', args: [], env: {}, preload: 'none' },
    ],
    defaultProfileId: 'good',
  })
  await h.manager.reconcileNow()
  const fixed = await waitStandby(h, 's-broken', 'broken')
  assert.equal(fixed.terminal.info.shell.path, 'bt:broken')
  assert.equal(h.manager.inspect('s-broken').failures.includes('broken'), false)
  console.log('  ok: preload failure is isolated and backed off; normal creation keeps working; fixing the profile recovers')
})

// ============================================================================
// 11. create waits for a pending preload instead of launching a second PTY.
// ============================================================================

await withHarness({
  controller: { spawnDelayMs: 35 },
  config: {
    profiles: [{ ...SHELL, preload: 'always' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-pending')
  await h.controller.shells(agent, signal)
  const pendingOwner = await waitFor(() => {
    const owner = h.owner('s-pending')
    return owner !== undefined && owner.pending.size === 1 ? owner : undefined
  }, 'the hidden allocation to be pending')
  const hiddenId = [...pendingOwner.pending.keys()][0]

  const taken = await h.controller.create(agent, { id: 'pending-1', cols: 80, rows: 24 }, signal)
  assert.equal(taken.id, 'pending-1')
  assert.equal(taken.shell.path, 'bt:shell')
  assert.equal(h.manager.inspect('s-pending').aliases[0].hiddenId, hiddenId, 'the create waited for the in-flight preload')
  assert.equal(h.owner('s-pending').terminals.get(hiddenId)?.info.state, 'running')
  assert.equal(h.controller.createCalls.some(call => call.id === 'pending-1'), false, 'no second PTY was launched for the create')

  const replacement = await waitStandby(h, 's-pending', 'shell', { notId: hiddenId })
  assert.notEqual(replacement.hiddenId, hiddenId)
  assert.equal(h.controller.createCalls.length, 2, 'only the initial hidden create and the replacement ran')
  console.log('  ok: create waits for a pending preload and reuses it without a duplicate allocation')
})

// ============================================================================
// 12. an existing terminal of the type prevents a standby when on-demand is
//     switched on; closing it prepares one; stale bt: and default matching.
// ============================================================================

await withHarness({
  config: {
    profiles: [{ ...SHELL, preload: 'none' }],
    defaultProfileId: 'shell',
  },
}, async (h) => {
  const agent = h.addAgent('s-switch')
  const first = await h.controller.create(agent, { id: 'switch-1', shellPath: 'bt:shell', cols: 80, rows: 24 }, signal)
  assert.equal(first.id, 'switch-1')
  assert.equal(first.shell.path, 'bt:shell')
  assert.equal(h.owner('s-switch').terminals.size, 1)

  // Switch on-demand while the visible terminal exists: no standby is prepared.
  h.save({ profiles: [{ ...SHELL, preload: 'on-demand' }], defaultProfileId: 'shell' })
  await h.manager.reconcileNow()
  await settle(30)
  await h.manager.reconcileNow()
  assert.equal(h.manager.inspect('s-switch').profileIds.length, 0, 'on-demand must not prepare while a terminal of the type exists')
  assert.equal(h.owner('s-switch').terminals.size, 1)

  // A stale bt: request resolves to the default profile; while the existing
  // terminal is open it is a native create, not a takeover.
  const stale = await h.controller.create(agent, { id: 'switch-stale', shellPath: 'bt:removed', cols: 80, rows: 24 }, signal)
  assert.equal(stale.id, 'switch-stale')
  assert.equal(stale.shell.path, 'bt:shell')
  assert.equal(h.owner('s-switch').terminals.size, 2)
  assert.equal(h.manager.inspect('s-switch').aliases.length, 0)

  // Closing every visible terminal prepares a standby for the default profile.
  await h.controller.close(agent, 'switch-1')
  await h.controller.close(agent, 'switch-stale')
  const standby = await waitStandby(h, 's-switch', 'shell')

  // A request without a shellPath (or with a stale bt:) now takes it over.
  const again = await h.controller.create(agent, { id: 'switch-2', shellPath: 'bt:gone', cols: 80, rows: 24 }, signal)
  assert.equal(again.id, 'switch-2')
  assert.equal(again.shell.path, 'bt:shell')
  assert.equal(h.manager.inspect('s-switch').aliases[0].hiddenId, standby.hiddenId)
  assert.equal(h.owner('s-switch').terminals.size, 1)
  console.log('  ok: on-demand respects existing terminals, stale bt: resolves to the default profile, and preload matches default/stale requests')
})

console.log('ALL PRELOAD ASSERTIONS PASSED')
