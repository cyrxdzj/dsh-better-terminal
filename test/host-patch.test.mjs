/**
 * Local harness for the Host half: exercises the prototype patch against a fake
 * terminal controller, without the running app.
 */
import assert from 'node:assert/strict'
import { apply, Config } from '../index.js'

const log = []
const effects = []

/** Wait for the microtask queue and one macrotask, so a feed has consumed what was queued. */
const settle = () => new Promise((resolve) => { setTimeout(resolve, 20) })

/** The shipped BrowserTerminal shape: one ordered frame queue per attachment. */
class FakeTerminal {
  constructor(id) {
    this.id = id
    this.sequence = 4
    this.followers = new Set()
    this.revisions = 0
  }

  broadcast(frame) {
    for (const follower of this.followers) follower.push(frame)
  }

  advance() { this.revisions += 1 }

  async *attach() {
    const queue = []
    let wake
    const follower = {
      push: (frame) => {
        queue.push(frame)
        const resume = wake
        wake = undefined
        resume?.()
      },
    }
    this.followers.add(follower)
    try {
      yield { type: 'snapshot', sequence: this.sequence, screen: '', info: { id: this.id }, writable: true }
      for (;;) {
        const next = queue.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        await new Promise((resolve) => { wake = resolve })
      }
    } finally {
      this.followers.delete(follower)
    }
  }
}

function makeContext(controller) {
  return {
    logger: {
      warn: (...args) => { log.push(['warn', ...args]) },
      info: (...args) => { log.push(['info', ...args]) },
    },
    fiber: { id: 'fake-fiber' },
    effect(callback, label) {
      effects.push({ label, dispose: callback() })
    },
    inject(names, callback) {
      if (names.includes('settings')) {
        callback({
          effect: (cb) => { effects.push({ label: 'settings-policy', dispose: cb() }) },
          settings: { configure: () => () => {} },
        })
      }
      if (names.includes('terminalController')) {
        callback({
          get: (name) => (name === 'terminalController' ? controller : undefined),
          effect: (cb, label) => { effects.push({ label, dispose: cb() }) },
        })
      }
    },
    get(name) {
      if (name === 'terminalController') return controller
      return undefined
    },
  }
}

/** The shipped controller shape our patch relies on. */
class FakeController {
  constructor() {
    this.config = { shell: undefined, shellCandidates: [] }
    this.typertRemote = { service: this, serviceKey: 'terminalController', namespace: 'terminal' }
    this.calls = []
    this.owners = new Map()
  }

  /** Mirror the shipped lookup the attach path goes through. */
  terminal(agent, id) {
    let owner = this.owners.get(agent.id)
    if (owner === undefined) {
      owner = { terminals: new Map() }
      this.owners.set(agent.id, owner)
    }
    let terminal = owner.terminals.get(id)
    if (terminal === undefined) {
      terminal = new FakeTerminal(id)
      owner.terminals.set(id, terminal)
    }
    return terminal
  }

  async shells(agent, signal) {
    this.calls.push(['shells', agent, signal])
    return [
      { path: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', name: 'powershell.exe', args: ['-NoLogo'] },
      { path: 'C:\\Windows\\System32\\cmd.exe', name: 'cmd.exe', args: [] },
      { path: 'C:\\Program Files\\Git\\bin\\bash.exe', name: 'bash.exe', args: ['-i'] },
    ]
  }

  execution() {
    return {
      workingDirectory: { ensure: async () => 'C:\\work\\demo' },
      subprocess: {
        resolveExecutable: async (command) => {
          if (command === 'missing.exe') throw new Error('Executable "missing.exe" was not found')
          if (command === 'pwsh.exe') return 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
          return `C:\\resolved\\${command}`
        },
      },
    }
  }

  async userLaunch(agent, request) {
    this.calls.push(['userLaunch', agent, request])
    return {
      argv: ['base', ...(request.shellPath === undefined ? [] : [request.shellPath])],
      env: { DSH_SESSION_ID: agent.id },
      info: {
        id: request.id, shell: { path: 'base', name: 'base', args: [] }, title: 'base',
        cwd: 'C:\\work\\demo', cols: request.cols, rows: request.rows,
        state: 'running', exitCode: null, origin: 'user', control: 'user',
      },
    }
  }
}

const controller = new FakeController()
const ctx = makeContext(controller)

/** Resolve a raw configuration the way Cordis does. */
const resolve = (raw) => Config['~standard'].validate(raw).value
const save = (ref, raw) => { ref[Symbol.for('cosmokit.volatile.write')](resolve(raw).get()) }

const config = resolve({
  profiles: [
    { id: 'pwsh7', name: 'PowerShell 7', command: 'pwsh.exe', args: ['-NoLogo', '-WorkingDirectory'], env: { FOO: 'bar' } },
    { id: 'cmd', name: 'CMD', command: 'cmd.exe' },
    { id: 'hidden', name: 'Hidden', command: 'nu.exe', enabled: false },
    { id: 'broken', name: 'Broken', command: 'missing.exe' },
  ],
  defaultProfileId: 'cmd',
})
apply(ctx, config)

const agent = { id: 'session-1', ctx: {} }
const signal = new AbortController().signal

// 1. shells(): configured profiles first (default first), shadowed discovered
//    shells removed, discovered remainder kept.
const shells = await controller.shells(agent, signal)
assert.deepEqual(shells.map(shell => shell.path), [
  'bt:cmd', 'bt:pwsh7', 'bt:broken',
  'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  'C:\\Program Files\\Git\\bin\\bash.exe',
])
assert.equal(shells[0].name, 'CMD')
assert.deepEqual(shells[1].args, ['-NoLogo', '-WorkingDirectory'])

// 2. A configured profile launches with its own argv and environment.
const launch = await controller.userLaunch(agent, { id: 'term-1', shellPath: 'bt:pwsh7', cols: 120, rows: 30 }, signal)
assert.deepEqual(launch.argv, ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-NoLogo', '-WorkingDirectory'])
assert.equal(launch.env.FOO, 'bar')
assert.equal(launch.env.COLORTERM, 'truecolor')
assert.equal(launch.env.DSH_SESSION_ID, 'session-1')
assert.deepEqual(launch.info.shell, { path: 'bt:pwsh7', name: 'PowerShell 7', args: ['-NoLogo', '-WorkingDirectory'] })
assert.equal(launch.info.title, 'PowerShell 7')
assert.equal(launch.info.cwd, 'C:\\work\\demo')

// 3. A disabled profile is not offered, and a stale identity falls back to the default.
assert.ok(!shells.some(shell => shell.path === 'bt:hidden'))
const stale = await controller.userLaunch(agent, { id: 'term-2', shellPath: 'bt:hidden', cols: 80, rows: 24 }, signal)
assert.equal(stale.info.shell.path, 'bt:cmd')

// 4. No shellPath uses the configured default.
const fallback = await controller.userLaunch(agent, { id: 'term-3', cols: 80, rows: 24 }, signal)
assert.equal(fallback.info.shell.path, 'bt:cmd')

// 5. A discovered shell keeps the shipped launch path.
const native = await controller.userLaunch(agent, { id: 'term-4', shellPath: 'C:\\Windows\\System32\\cmd.exe', cols: 80, rows: 24 }, signal)
assert.deepEqual(native.argv, ['base', 'C:\\Windows\\System32\\cmd.exe'])

// 6. includeDiscovered:false drops the discovered remainder.
save(config, { profiles: config.get().profiles, defaultProfileId: 'cmd', includeDiscovered: false })
const onlyProfiles = await controller.shells(agent, signal)
assert.deepEqual(onlyProfiles.map(shell => shell.path), ['bt:cmd', 'bt:pwsh7', 'bt:broken'])

// 7. A live save without a restart is visible on the next launch.
save(config, {
  profiles: [{ id: 'wsl', name: 'WSL', command: 'wsl.exe' }],
  defaultProfileId: 'wsl',
})
const afterSave = await controller.shells(agent, signal)
assert.equal(afterSave[0].path, 'bt:wsl')
assert.equal(afterSave.length, 4)
const wsl = await controller.userLaunch(agent, { id: 'term-5', cols: 80, rows: 24 }, signal)
assert.deepEqual(wsl.argv, ['C:\\resolved\\wsl.exe'])

// 8. An unresolvable command fails with a message that names the profile.
save(config, { profiles: [{ id: 'broken', name: 'Broken', command: 'missing.exe' }] })
await assert.rejects(
  () => controller.userLaunch(agent, { id: 'term-6', shellPath: 'bt:broken', cols: 80, rows: 24 }, signal),
  error => /better-terminal/.test(error.message) && /Broken/.test(error.message) && /missing\.exe/.test(error.message),
)

// 9. Removing every profile restores the shipped behaviour exactly.
save(config, { profiles: [] })
const restored = await controller.shells(agent, signal)
assert.equal(restored.length, 3)
assert.equal(restored[0].name, 'powershell.exe')

// 10. Attaching a screen paints the configured palette once, as terminal output.
const paletteTerminal = controller.terminal(agent, 'term-palette')
const painted = []
void (async () => {
  for await (const frame of paletteTerminal.attach([], {}, signal)) painted.push(frame)
})()
await settle()
assert.equal(painted.length, 2)
assert.equal(painted[0].type, 'snapshot')
assert.equal(painted[1].type, 'output')
assert.equal(painted[1].sequence, painted[0].sequence + 1)
assert.equal(painted[1].data.split('\u0007').filter(Boolean).length, 16)
assert.ok(painted[1].data.startsWith('\u001b]4;0;#0C0C0C\u0007'), 'the first entry must be Campbell black')
assert.ok(painted[1].data.includes('\u001b]4;4;#0037DA\u0007'), 'ANSI blue must be Campbell blue')

// 11. A saved palette repaints an open screen without reopening the terminal.
save(config, { profiles: [], palette: 'dracula' })
await new Promise((resolve) => { setTimeout(resolve, 1300) })
assert.equal(painted.length, 3)
assert.equal(painted[2].type, 'output')
assert.equal(painted[2].sequence, painted[1].sequence + 1)
assert.ok(painted[2].data.includes('\u001b]4;4;#BD93F9\u0007'), 'ANSI blue must follow the saved palette')

// 12. The "none" palette leaves the built-in colours alone.
save(config, { profiles: [], palette: 'none' })
const plainTerminal = controller.terminal(agent, 'term-none')
const plain = []
void (async () => {
  for await (const frame of plainTerminal.attach([], {}, signal)) plain.push(frame)
})()
await settle()
assert.equal(plain.length, 1, 'no palette frame may be sent when the palette is inherited')

// 13. Unloading the plugin restores the original methods.
//     The Host disposer is async (preload cleanup runs before the prototype is
//     restored), and Cordis awaits effect disposers during unload.
for (const effect of effects) await effect.dispose?.()
const afterDispose = await controller.shells(agent, signal)
assert.equal(afterDispose.length, 3)
assert.equal(afterDispose[0].path, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')

// 14. A controller that mounts later still receives the extension, which is the
//     order a cold start can produce.
save(config, {
  profiles: [{ id: 'late', name: 'Late', command: 'bash.exe' }],
  defaultProfileId: 'late',
})
const lateEffects = []
const latePending = []
let lateController
const lateCtx = {
  logger: { warn: () => {}, info: () => {} },
  fiber: { id: 'late-fiber' },
  effect: (callback, label) => { lateEffects.push({ label, dispose: callback() }) },
  inject: (names, callback) => { if (names.includes('terminalController')) latePending.push(callback) },
  get: (name) => (name === 'terminalController' ? lateController : undefined),
}
apply(lateCtx, config)
assert.equal(latePending.length, 1, 'the extension must wait for the service instead of reading it once')
lateController = new FakeController()
for (const entry of latePending.splice(0)) {
  entry({
    get: (name) => (name === 'terminalController' ? lateController : undefined),
    effect: (callback, label) => { lateEffects.push({ label, dispose: callback() }) },
  })
}
const lateShells = await lateController.shells(agent, signal)
assert.equal(lateShells[0].path, 'bt:late', 'the configured profile must appear once the controller mounts')
assert.equal(lateShells[0].name, 'Late')
for (const effect of lateEffects) await effect.dispose?.()

// 15. Duplicate and hostile identities stay distinct instead of colliding.
save(config, {
  profiles: [
    { id: 'same', name: 'First', command: 'a.exe' },
    { id: 'same', name: 'Second', command: 'b.exe' },
    { id: 'in valid!', name: 'Third', command: 'c.exe' },
    { id: '', name: '', command: 'd.exe' },
  ],
})
apply(ctx, config)
const identities = (await controller.shells(agent, signal)).map(shell => shell.path)
assert.deepEqual(identities.slice(0, 4), ['bt:same', 'bt:same-2', 'bt:profile-3', 'bt:profile-4'])
save(config, { profiles: [] })

console.log('warnings:', JSON.stringify(log, null, 2))
console.log('ALL HOST PATCH ASSERTIONS PASSED')
