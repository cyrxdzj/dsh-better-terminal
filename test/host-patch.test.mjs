/**
 * Local harness for the Host half: exercises the prototype patch against a fake
 * terminal controller, without the running app.
 */
import assert from 'node:assert/strict'
import { apply, Config } from '../index.js'

const log = []
const effects = []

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

// 10. Unloading the plugin restores the original methods.
for (const effect of effects) effect.dispose()
const afterDispose = await controller.shells(agent, signal)
assert.equal(afterDispose.length, 3)
assert.equal(afterDispose[0].path, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')

// 11. Duplicate and hostile identities stay distinct instead of colliding.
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
