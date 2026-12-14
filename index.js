/**
 * Host half of dsh-better-terminal.
 *
 * The shipped "new terminal" feature only knows how to launch the shells it
 * discovers itself: `@deepseek-ai/dsh-api-terminal-controller` derives a
 * discovered shell's arguments from its file name and has no way to attach
 * environment variables. Its `shells()` Remote method cannot be extended with
 * another plugin's data, and `terminalController` is a single-owner service, so
 * this plugin extends the mounted controller in place:
 *
 * - `shells()` reports the person's configured terminal profiles in front of
 *   the discovered shells, which is exactly the data the sidebar's shell menu
 *   and the remembered-shell default read.
 * - `userLaunch()` launches a configured profile with its own command,
 *   arguments and environment instead of the derived defaults.
 * - the attach path of each terminal receives the configured ANSI palette as
 *   OSC 4 output. That is the only channel a plugin has into the shipped
 *   screen: the xterm instance belongs to another package and the application
 *   theme never sets the sixteen ANSI colors, so a prompt otherwise renders in
 *   xterm's built-in Tango palette.
 * - profiles with `preload: 'on-demand'` or `preload: 'always'` keep one hidden
 *   terminal ready per active Session. The hidden process is created through
 *   the shipped `create()` under an internal identity; a person's `create()`
 *   takes it over through an alias, so the browser keeps using its own
 *   requested identity while the same PTY/process is reused. Untaken hidden
 *   terminals stay out of `list()`/`watch()` and are reclaimed on unload.
 *
 * All extensions are prototype methods that the Typert Gateway resolves by
 * name on every call, so the browser half keeps working against the untouched
 * `terminal` Remote namespace.
 *
 * The package imports no harness package: a plugin installed from a linked
 * checkout resolves modules from its own directory, where the harness's
 * packages are not reachable. It imports only its own `./lib/*.js` modules.
 * `Config` therefore carries the same contract a generated schemastery schema
 * would: the Standard Schema `validate` Cordis resolves config with, the
 * metadata the settings projection reads, and the serialized envelope the
 * browser rehydrates. It is one live reference, so a save in Settings updates
 * this plugin's value in place instead of restarting it, and the next terminal
 * picks the new profile list up.
 *
 * The AI agent's own shell (`ctx.shell` over `ctx.subprocess`, used by the
 * `pwsh` tool) is configured separately from the sidebar terminal; that half
 * lives in `./lib/llm-terminal.js` and is installed from `apply`. Sidebar
 * preloading lives in `./lib/preload.js` and is wired into the controller
 * patch below.
 */

import { installLlmTerminal, normalizeLlmEncoding } from './lib/llm-terminal.js'
import { createPreloadManager, preloadMode, PRELOAD } from './lib/preload.js'

/** Marker prefix of a synthetic shell path that names one configured profile. */
const PROFILE_PREFIX = 'bt:'

/** Marker stored on the controller prototype, so one Host patches it once. */
const PATCH = Symbol.for('dsh-better-terminal/controller-patch')

/** Installed originals, kept on the prototype while the patch is live. */
const ORIGINAL = Symbol.for('dsh-better-terminal/controller-original')

/** Write channel of the harness's shared volatile-reference protocol. */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/** Marker stored on the terminal implementation prototype, so it is wrapped once. */
const ATTACH_PATCH = Symbol.for('dsh-better-terminal/attach-patch')

/**
 * ANSI palettes offered for the terminal screen. xterm.js renders the sixteen
 * ANSI colors from its built-in Tango palette unless something overrides them,
 * and the shipped terminal only sets foreground, background, cursor and
 * selection, so a prompt looks markedly darker here than in Windows Terminal.
 * A program can replace those sixteen entries with OSC 4, which the terminal
 * screen observes (and re-applies after a theme change), so the palette travels
 * as ordinary terminal output instead of a renderer option this plugin cannot
 * reach. `none` leaves the built-in palette alone.
 */
const PALETTES = {
  none: null,
  campbell: [
    '#0C0C0C', '#C50F1F', '#13A10E', '#C19C00', '#0037DA', '#881798', '#3A96DD', '#CCCCCC',
    '#767676', '#E74856', '#16C60C', '#F9F1A5', '#3B78FF', '#B4009E', '#61D6D6', '#F2F2F2',
  ],
  'campbell-powershell': [
    '#012456', '#C50F1F', '#13A10E', '#C19C00', '#0037DA', '#881798', '#3A96DD', '#CCCCCC',
    '#767676', '#E74856', '#16C60C', '#F9F1A5', '#3B78FF', '#B4009E', '#61D6D6', '#F2F2F2',
  ],
  'one-half-dark': [
    '#282C34', '#E06C75', '#98C379', '#E5C07B', '#61AFEF', '#C678DD', '#56B6C2', '#DCDFE4',
    '#5A6374', '#E06C75', '#98C379', '#E5C07B', '#61AFEF', '#C678DD', '#56B6C2', '#DCDFE4',
  ],
  'solarized-dark': [
    '#073642', '#DC322F', '#859900', '#B58900', '#268BD2', '#D33682', '#2AA198', '#EEE8D5',
    '#002B36', '#CB4B16', '#586E75', '#657B83', '#839496', '#6C71C4', '#93A1A1', '#FDF6E3',
  ],
  dracula: [
    '#21222C', '#FF5555', '#50FA7B', '#F1FA8C', '#BD93F9', '#FF79C6', '#8BE9FD', '#F8F8F2',
    '#6272A4', '#FF6E6E', '#69FF94', '#FFFFA5', '#D6ACFF', '#FF92DF', '#A4FFFF', '#FFFFFF',
  ],
}

/**
 * Serialized schemastery envelope of the configuration shape. The settings
 * projection and the browser both rehydrate a schema from it, so it must stay
 * a plain JSON value describing exactly the fields {@link normalizeConfig}
 * returns.
 */
const CONFIG_JSON = {
  // The root of the envelope is `refs[uid]`, so `uid` stays the root's own id.
  uid: 23,
  refs: {
    1: { type: 'string', meta: { default: '' } },
    3: { type: 'string', meta: { default: '' } },
    5: { type: 'string', meta: { default: '' } },
    6: { type: 'string', meta: {} },
    8: { type: 'array', meta: { default: [] }, inner: 6 },
    9: { type: 'string', meta: {} },
    11: { type: 'string', meta: {} },
    12: { type: 'dict', meta: { default: {} }, inner: 9, sKey: 11 },
    14: { type: 'boolean', meta: { default: true } },
    15: { type: 'object', meta: { default: {} }, dict: { id: 1, name: 3, command: 5, args: 8, env: 12, enabled: 14, preload: 25 } },
    17: { type: 'array', meta: { default: [] }, inner: 15 },
    19: { type: 'string', meta: { default: '' } },
    21: { type: 'boolean', meta: { default: true } },
    24: { type: 'string', meta: { default: 'campbell' } },
    25: { type: 'string', meta: { default: 'none' } },
    26: { type: 'string', meta: { default: '' } },
    28: { type: 'string', meta: { default: 'utf-8' } },
    23: {
      type: 'object',
      meta: { default: {}, volatile: true },
      dict: {
        profiles: 17,
        defaultProfileId: 19,
        includeDiscovered: 21,
        palette: 24,
        llmTerminalCommand: 26,
        llmTerminalEncoding: 28,
      },
    },
  },
}

/**
 * Copy plain configuration data into an immutable snapshot.
 * @param value - validated configuration data.
 * @returns a deeply frozen copy.
 */
function snapshot(value) {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return Object.freeze(value.map(entry => snapshot(entry)))
  return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, snapshot(entry)])))
}

/**
 * Create one live configuration reference implementing the harness's shared
 * volatile protocol, which keeps the reference object stable while its value
 * is replaced.
 * @param value - validated configuration data.
 * @returns a frozen reference.
 */
function createVolatile(value) {
  let current = snapshot(value)
  return Object.freeze({
    get: () => current,
    [VOLATILE_WRITE]: (next) => { current = snapshot(next) },
  })
}

/**
 * Recognize a live configuration reference.
 * @param value - candidate value.
 * @returns whether it implements the volatile protocol.
 */
function isVolatile(value) {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value
}

/**
 * Read one string field.
 * @param value - candidate value.
 * @returns the value when it is a string, otherwise an empty string.
 */
function text(value) {
  return typeof value === 'string' ? value : ''
}

/**
 * Keep only string-valued environment entries.
 * @param env - configured environment.
 * @returns a plain string map.
 */
function plainEnvironment(env) {
  const result = {}
  if (env === null || typeof env !== 'object' || Array.isArray(env)) return result
  for (const [key, value] of Object.entries(env)) {
    if (key === '' || value === undefined || value === null) continue
    result[key] = String(value)
  }
  return result
}

/**
 * Read the configured profile list into the persisted shape.
 * @param list - raw configured array.
 * @returns one entry per saved profile, in configured order.
 */
function parseProfiles(list) {
  if (!Array.isArray(list)) return []
  const profiles = []
  for (const raw of list) {
    if (raw === null || typeof raw !== 'object') continue
    profiles.push({
      id: text(raw.id),
      name: text(raw.name),
      command: text(raw.command),
      args: Array.isArray(raw.args) ? raw.args.map(argument => String(argument)) : [],
      env: plainEnvironment(raw.env),
      enabled: raw.enabled !== false,
      // Added after the first releases: an older configuration has no field
      // and therefore keeps the shipped behaviour (no background terminal).
      preload: preloadMode(raw.preload),
    })
  }
  return profiles
}

/**
 * Resolve one palette name, keeping an unknown name on the built-in default.
 * @param value - candidate palette name.
 * @returns a key of {@link PALETTES}.
 */
function paletteId(value) {
  const id = text(value)
  return Object.prototype.hasOwnProperty.call(PALETTES, id) ? id : 'campbell'
}

/**
 * Normalize one configuration candidate, as the schema contract requires.
 * @param raw - raw configuration.
 * @returns profiles, default identity, the discovered-shell flag, the palette
 *   and the LLM terminal settings.
 */
function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    profiles: parseProfiles(source.profiles),
    defaultProfileId: text(source.defaultProfileId),
    includeDiscovered: source.includeDiscovered !== false,
    palette: paletteId(source.palette),
    llmTerminalCommand: text(source.llmTerminalCommand).trim(),
    llmTerminalEncoding: normalizeLlmEncoding(source.llmTerminalEncoding),
  }
}

/**
 * One top-level field of the config envelope, as a schema node.
 *
 * Harness 0.3.0 projects a plugin's browser-synced Config from the live schema:
 * `hasSyncedFields` walks the `dict` of an object node and throws
 * `object schema has no dict` when it is missing, which took the whole
 * projection service down for every plugin. This hand-written schema has no
 * schemastery nodes, so each field is declared here as a volatile node that
 * serializes back to the envelope ref it names.
 * @param uid - envelope ref id of the field's schema.
 * @returns the field node.
 */
function configField(uid) {
  return {
    meta: { volatile: true },
    toJSON() {
      return { uid, refs: CONFIG_JSON.refs }
    },
  }
}

/**
 * Configuration schema of this plugin.
 *
 * `validate` is the Standard Schema entry Cordis resolves plugin config with;
 * `toJSON` is the serialized schemastery envelope the settings projection and
 * the browser rehydrate. `dict` describes the top-level fields for the
 * browser-synced projection only; it carries no validation of its own. The
 * whole reference is volatile, so the loader commits a save in place instead of
 * restarting the plugin.
 */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'schemastery',
    validate(value) {
      try {
        return { value: createVolatile(normalizeConfig(value)) }
      } catch (error) {
        return { issues: [{ message: error instanceof Error ? error.message : String(error), path: [] }] }
      }
    },
  },
  meta: { default: {}, volatile: true },
  type: 'object',
  dict: {
    profiles: configField(17),
    defaultProfileId: configField(19),
    includeDiscovered: configField(21),
    palette: configField(24),
    llmTerminalCommand: configField(26),
    llmTerminalEncoding: configField(28),
  },
  /**
   * Serialize this schema, as schemastery's own schemas do.
   * @returns a detached envelope the settings projection can rehydrate.
   */
  toJSON() {
    return JSON.parse(JSON.stringify(CONFIG_JSON))
  },
}

/**
 * Read the trailing file name of an executable path or bare name.
 * @param command - executable path or name.
 * @returns its last segment.
 */
function baseName(command) {
  const path = String(command)
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

/**
 * Compare executable identity the way the terminal controller does: file name
 * without a trailing `.exe`, case-insensitively.
 * @param path - executable path or name.
 * @returns a comparable kind.
 */
function shellKind(path) {
  return baseName(path).toLowerCase().replace(/\.exe$/u, '')
}

/**
 * Live configuration readers, replaced on every `apply`. The prototype patch
 * outlives one plugin instance, so it must never close over a stale Config.
 */
const live = {
  config: () => ({}),
  warn: () => {},
}

/**
 * Read the current configuration value from the live reference.
 * @returns the configuration object.
 */
function currentConfig() {
  try {
    const value = live.config()
    return normalizeConfig(isVolatile(value) ? value.get() : value)
  } catch (error) {
    live.warn('better-terminal: reading the terminal configuration failed', error)
    return normalizeConfig({})
  }
}

/**
 * Profiles the person can currently use: enabled, with a command, and with an
 * identity that can be carried inside a synthetic shell path.
 * @returns usable profiles in configured order.
 */
function enabledProfiles() {
  const used = new Set()
  const profiles = []
  for (const [index, profile] of currentConfig().profiles.entries()) {
    if (!profile.enabled) continue
    if (profile.command.trim() === '') continue
    const base = /^[\w.-]{1,64}$/u.test(profile.id) ? profile.id : `profile-${index + 1}`
    // A hand-edited configuration can repeat an identity; keep every profile
    // addressable instead of hiding the duplicates from the menu.
    let id = base
    let suffix = 2
    while (used.has(id)) {
      id = `${base}-${suffix}`
      suffix += 1
    }
    used.add(id)
    profiles.push({
      ...profile,
      id,
      name: profile.name.trim() === '' ? baseName(profile.command) : profile.name.trim(),
    })
  }
  return profiles
}

/**
 * Resolve the configured default profile.
 * @param profiles - usable profiles.
 * @returns the profile named by `defaultProfileId`, when it exists.
 */
function defaultProfile(profiles) {
  const id = currentConfig().defaultProfileId
  if (id === '') return undefined
  return profiles.find(profile => profile.id === id)
}

/**
 * Order the reported shells: the default profile first, then the rest.
 * @param profiles - usable profiles.
 * @returns profiles in menu order.
 */
function profileOrder(profiles) {
  const fallback = defaultProfile(profiles)
  if (fallback === undefined) return profiles
  return [fallback, ...profiles.filter(profile => profile !== fallback)]
}

/**
 * Build the OSC 4 sequence that replaces the sixteen ANSI palette entries.
 * @param colors - sixteen `#rrggbb` strings in ANSI order.
 * @returns the concatenated escape sequences.
 */
function oscPalette(colors) {
  let sequence = ''
  for (let index = 0; index < colors.length; index += 1) {
    sequence += `\u001b]4;${index};${colors[index]}\u0007`
  }
  return sequence
}

/**
 * Publish the configured palette to every attachment of one terminal, as if the
 * running program had printed it. The terminal screen reads the entries from
 * its own output, and the shipped theme observer keeps them when it re-applies
 * the application colors later. The frame counter is advanced here so the
 * injected frame keeps the sequence the client validates.
 * @param terminal - BrowserTerminal of the shipped controller.
 * @returns whether a frame was queued.
 */
function publishPalette(terminal) {
  const colors = PALETTES[paletteId(currentConfig().palette)]
  if (colors === undefined || colors === null) return false
  const followers = terminal?.followers
  if (!(followers instanceof Set) || followers.size === 0) return false
  const previous = terminal.sequence
  const sequence = (Number.isSafeInteger(previous) ? previous : 0) + 1
  terminal.sequence = sequence
  terminal.broadcast({ type: 'output', sequence, data: oscPalette(colors) })
  if (typeof terminal.advance === 'function') terminal.advance()
  return true
}

/**
 * Collect the terminals a Session owner still holds.
 * @param controller - mounted terminal controller.
 * @returns the live terminal instances.
 */
function liveTerminals(controller) {
  const terminals = []
  const owners = controller?.owners
  if (!(owners instanceof Map)) return terminals
  for (const owner of owners.values()) {
    const held = owner?.terminals
    if (!(held instanceof Map)) continue
    for (const terminal of held.values()) terminals.push(terminal)
  }
  return terminals
}

/**
 * The one attach wrap this plugin installed, so unloading can restore the
 * shipped implementation instead of leaving a wrapper over a dead plugin.
 */
let attachPatch

/**
 * Wrap the attach path of one terminal implementation so a freshly attached
 * screen receives the configured palette right after its recovery snapshot.
 * @param instance - one terminal instance of the shipped controller.
 * @returns nothing; the wrap is remembered on the instance's prototype.
 */
function prepareTerminal(instance) {
  if (instance === null || typeof instance !== 'object') return
  if (attachPatch !== undefined) return
  const prototype = Object.getPrototypeOf(instance)
  if (prototype === null || prototype[ATTACH_PATCH] === true) return
  const originalAttach = prototype.attach
  if (typeof originalAttach !== 'function') {
    live.warn('better-terminal: the terminal implementation exposes no attach(); palettes stay disabled')
    return
  }

  function attach(input, limits, signal, inputWindow) {
    const terminal = this
    const stream = originalAttach.call(terminal, input, limits, signal, inputWindow)
    // The snapshot is the first frame; the palette follows it so the client
    // already has a screen to repaint, and so a reconnect repaints a new one.
    return (async function* forwards() {
      let pending = true
      for await (const frame of stream) {
        yield frame
        if (!pending) continue
        pending = false
        try {
          publishPalette(terminal)
        } catch (error) {
          live.warn('better-terminal: sending the terminal palette failed', error)
        }
      }
    })()
  }

  Object.defineProperty(prototype, ATTACH_PATCH, { value: true, configurable: true, writable: true })
  Object.defineProperty(prototype, 'attach', { value: attach, configurable: true, writable: true })
  attachPatch = { prototype, original: originalAttach }
}

/**
 * Restore the shipped attach implementation once the extension is unloaded.
 * @returns nothing.
 */
function restoreAttachPatch() {
  if (attachPatch === undefined) return
  const { prototype, original } = attachPatch
  attachPatch = undefined
  Object.defineProperty(prototype, 'attach', { value: original, configurable: true, writable: true })
  Reflect.deleteProperty(prototype, ATTACH_PATCH)
}

/**
 * Install the extension over the mounted terminal controller.
 * @param ctx - Host context owning the terminal controller.
 * @param config - validated plugin configuration holding the live fields.
 */
export function apply(ctx, config) {
  live.config = () => config
  live.warn = (message, error) => {
    try {
      ctx.logger?.warn?.(message, error)
    } catch {
      // Logging must never break terminal creation.
    }
  }

  // The controller mounts asynchronously, so wait for the service instead of
  // reading it once: on a cold start this plugin can be applied before the
  // controller exists, and a one-shot `get` would silently leave the menu on
  // the shells DSH discovered by itself.
  ctx.inject(['terminalController'], (terminals) => {
    terminals.effect(() => install(terminals), 'better-terminal: terminal controller extension')
  })
  // The AI agent's shell is the separate `ctx.shell`/`ctx.subprocess` seam;
  // wait for both so a cold start or a late mount still receives the LLM
  // terminal command and output encoding.
  ctx.inject(['shell', 'subprocess'], (services) => {
    services.effect(
      () => installLlmTerminal(services, {
        readConfig: () => currentConfig(),
        warn: (message, error) => live.warn(message, error),
      }),
      'better-terminal: llm terminal extension',
    )
  })
  // The section owns its own page, so the generated Plugins form would duplicate it.
  ctx.inject(['settings'], (settingsCtx) => {
    ctx.effect(
      () => settingsCtx.settings.configure({ auto: false }, ctx.fiber),
      'better-terminal: settings page policy',
    )
  })
}

/**
 * Patch the controller prototype once and report the live extension.
 * @param ctx - Host context whose `terminalController` is available.
 * @returns the disposer restoring the original methods.
 */
function install(ctx) {
  const service = ctx.get('terminalController')
  if (service === undefined || service === null) {
    live.warn('better-terminal: the terminal controller is not mounted; terminal profiles stay disabled')
    return () => {}
  }
  // The Gateway exposes a traced view; its frozen binding names the real instance.
  const binding = Reflect.get(service, 'typertRemote')
  const controller = binding !== undefined && binding !== null && typeof binding === 'object' && binding.service !== undefined
    ? binding.service
    : service
  const prototype = Object.getPrototypeOf(controller)
  if (prototype === null) return () => {}
  if (prototype[PATCH] === true) return () => {}

  const originalShells = prototype.shells
  const originalUserLaunch = prototype.userLaunch
  if (typeof originalShells !== 'function' || typeof originalUserLaunch !== 'function') {
    live.warn('better-terminal: terminal controller does not expose shells/userLaunch; profiles stay disabled')
    return () => {}
  }
  const originalTerminal = prototype.terminal
  const originalCreate = prototype.create
  const originalClose = prototype.close
  const originalList = prototype.list
  const originalRetain = prototype.retain
  const originalAttach = prototype.attach
  const originalWatch = prototype.watch
  const originalOpenForAgent = prototype.openForAgent

  // Preloading reaches into the controller's owner bookkeeping and needs every
  // lifecycle method; when an incompatible (or minimal test) controller lacks
  // them, profiles and palettes still install and preload simply stays off.
  const preloadOriginals = {
    create: originalCreate,
    close: originalClose,
    list: originalList,
    retain: originalRetain,
    attach: originalAttach,
    watch: originalWatch,
    openForAgent: originalOpenForAgent,
  }
  const preloadSupported = ['create', 'close', 'list', 'retain', 'attach', 'watch']
    .every(name => typeof preloadOriginals[name] === 'function')
    && controller.owners instanceof Map
    && typeof controller.changed === 'function'
  let preload
  if (preloadSupported) {
    try {
      preload = createPreloadManager({
        controller,
        originals: preloadOriginals,
        profiles: enabledProfiles,
        findProfile: id => enabledProfiles().find(profile => profile.id === id),
        profileForRequest,
        // `watch` only receives a Session id; a live Agent is looked up from the
        // Agent registry at reconcile time. `get` neither resolves nor resumes
        // an inactive Session, so an offline watched Session is never preloaded.
        agentService: () => {
          try {
            const agents = ctx.get('agents')
            return typeof agents?.get === 'function' ? agents : undefined
          } catch {
            return undefined
          }
        },
        warn: (message, error) => { live.warn(message, error) },
      })
    } catch (error) {
      preload = undefined
      live.warn('better-terminal: installing terminal preloading failed; profiles keep working', error)
    }
  }

  // Parameter names stay those of the shipped methods, because the Gateway
  // derives the wire signature of a source-described method from the method's
  // own source text. For example `create(agent, request, signal)` keeps `agent`
  // mapped to the wire field `agentId`.
  function shells(agent, signal) {
    if (preload !== undefined) {
      try { preload.activate(agent) } catch (error) { live.warn('better-terminal: activating a Session for preload failed', error) }
    }
    return extendShells(this, originalShells, agent, signal)
  }

  function userLaunch(agent, request, signal) {
    return launchProfile(this, originalUserLaunch, agent, request, signal)
  }

  // The shipped lookups all pass through this helper before they touch a
  // terminal, so wrapping it reaches the implementation the palette patch needs
  // without depending on a private field of the controller itself. It also
  // translates a browser-requested identity to the hidden terminal an alias
  // points at, which covers rename/readScreen/handBack/inspectActivity too.
  const terminal = typeof originalTerminal === 'function'
    ? function terminal(agent, id) {
      let target = id
      if (preload !== undefined) {
        try { target = preload.resolveTerminalId(agent, id) } catch (error) { live.warn('better-terminal: translating a terminal identity failed', error) }
      }
      const instance = originalTerminal.call(this, agent, target)
      try {
        prepareTerminal(instance)
      } catch (error) {
        live.warn('better-terminal: preparing the terminal screen failed', error)
      }
      return instance
    }
    : undefined

  const wrapped = { shells, userLaunch }
  if (terminal !== undefined) wrapped.terminal = terminal

  if (preload !== undefined) {
    wrapped.create = function create(agent, request, signal) {
      return preload.create(this, agent, request, signal)
    }
    wrapped.close = function close(agent, id) {
      return preload.close(this, agent, id)
    }
    wrapped.list = function list(sessionId) {
      return preload.list(this, sessionId)
    }
    wrapped.retain = function retain(sessionId, id, signal) {
      return preload.retain(this, sessionId, id, signal)
    }
    wrapped.attach = function attach(agent, id, signal) {
      return preload.attach(this, agent, id, signal)
    }
    wrapped.watch = function watch(sessionId, signal) {
      return preload.watch(this, sessionId, signal)
    }
    if (typeof originalOpenForAgent === 'function') {
      wrapped.openForAgent = function openForAgent(agent, request, signal) {
        return preload.openForAgent(this, agent, request, signal)
      }
    }
  }

  const allOriginals = {
    shells: originalShells,
    userLaunch: originalUserLaunch,
    terminal: originalTerminal,
    create: originalCreate,
    close: originalClose,
    list: originalList,
    retain: originalRetain,
    attach: originalAttach,
    watch: originalWatch,
    openForAgent: originalOpenForAgent,
  }
  Object.defineProperty(prototype, PATCH, { value: true, configurable: true, writable: true })
  Object.defineProperty(prototype, ORIGINAL, { value: allOriginals, configurable: true, writable: true })
  for (const [name, method] of Object.entries(wrapped)) {
    try {
      Object.defineProperty(prototype, name, { value: method, configurable: true, writable: true })
    } catch (error) {
      live.warn(`better-terminal: wrapping the terminal controller's ${name}() failed`, error)
    }
  }
  if (preload !== undefined) {
    try {
      Object.defineProperty(prototype, PRELOAD, { value: preload, configurable: true, writable: true })
    } catch {
      // The wrappers keep working; only the test/diagnostic handle is missing.
    }
  }

  // The palette is part of the saved configuration, so a screen that is already
  // attached repaints when it changes instead of waiting for a new terminal.
  let painted = paletteId(currentConfig().palette)
  const timer = setInterval(() => {
    const next = paletteId(currentConfig().palette)
    if (next === painted) return
    painted = next
    for (const instance of liveTerminals(controller)) {
      try {
        publishPalette(instance)
      } catch (error) {
        live.warn('better-terminal: repainting an open terminal failed', error)
      }
    }
  }, 1000)
  if (typeof timer?.unref === 'function') timer.unref()

  return async () => {
    clearInterval(timer)
    // Preload cleanup runs while the wrappers are still installed: aliases are
    // migrated back to requested identities, hidden terminals are closed, and
    // taken-over terminals keep working. Then every prototype method returns to
    // its shipped implementation.
    if (preload !== undefined) {
      try { await preload.dispose() } catch (error) { live.warn('better-terminal: cleaning up terminal preloads failed', error) }
    }
    restoreAttachPatch()
    if (prototype[PATCH] !== true) return
    const originals = prototype[ORIGINAL]
    for (const name of ['shells', 'userLaunch', 'terminal', 'create', 'close', 'list', 'retain', 'attach', 'watch', 'openForAgent']) {
      const original = originals?.[name]
      if (typeof original !== 'function') continue
      try {
        Object.defineProperty(prototype, name, { value: original, configurable: true, writable: true })
      } catch (error) {
        live.warn(`better-terminal: restoring the terminal controller's ${name}() failed`, error)
      }
    }
    Reflect.deleteProperty(prototype, PATCH)
    Reflect.deleteProperty(prototype, ORIGINAL)
    Reflect.deleteProperty(prototype, PRELOAD)
  }
}

/**
 * Report configured profiles in front of the discovered shells.
 * @param controller - receiving controller instance.
 * @param originalShells - the shipped implementation.
 * @param agent - Session owner supplied by the Gateway.
 * @param signal - discovery cancellation.
 * @returns the configured profiles, default first, then the discovered shells
 *   that no configured profile shadows.
 */
async function extendShells(controller, originalShells, agent, signal) {
  const discovered = await originalShells.call(controller, agent, signal)
  try {
    const profiles = enabledProfiles()
    if (profiles.length === 0) return discovered
    const configured = profileOrder(profiles).map(profile => ({
      path: `${PROFILE_PREFIX}${profile.id}`,
      name: profile.name,
      args: [...profile.args],
    }))
    // A configured profile replaces the discovered entry for the same
    // executable: the person already chose that shell's arguments.
    const shadowed = new Set(profiles.map(profile => shellKind(profile.command)))
    const remainder = currentConfig().includeDiscovered
      ? discovered.filter(shell => !shadowed.has(shellKind(shell.path)))
      : []
    return [...configured, ...remainder]
  } catch (error) {
    live.warn('better-terminal: reporting terminal profiles failed', error)
    return discovered
  }
}

/**
 * Resolve the configured profile one launch request names. Requests without a
 * shell path use the configured default; a synthetic `bt:` path that no longer
 * names a usable profile falls back to the default, exactly like the shipped
 * `userLaunch()` would fall back to the discovered default. A request for a
 * discovered shell (or no usable profile at all) resolves to undefined.
 * @param shellPath - requested shell path, when one was supplied.
 * @returns the matching eligible profile, or undefined to use the shipped launch.
 */
function profileForRequest(shellPath) {
  const profiles = enabledProfiles()
  if (profiles.length === 0) return undefined
  const requested = typeof shellPath === 'string' ? shellPath : undefined
  if (requested === undefined) return defaultProfile(profiles)
  if (!requested.startsWith(PROFILE_PREFIX)) return undefined
  return profiles.find(candidate => `${PROFILE_PREFIX}${candidate.id}` === requested) ?? defaultProfile(profiles)
}

/**
 * Launch a configured profile, or fall back to the shipped launch path.
 * @param controller - receiving controller instance.
 * @param originalUserLaunch - the shipped implementation.
 * @param agent - Session owner supplied by the Gateway.
 * @param request - terminal identity and dimensions.
 * @param signal - allocation cancellation.
 * @returns the launch description consumed by the controller's spawn path.
 */
async function launchProfile(controller, originalUserLaunch, agent, request, signal) {
  // The profile list can change between discovery and launch; a stale identity
  // falls back to the configured default instead of failing.
  const profile = profileForRequest(request?.shellPath)
  if (profile === undefined) return originalUserLaunch.call(controller, agent, request, signal)
  return profileLaunch(controller, agent, request, profile, signal)
}

/**
 * Build the launch description for one configured profile.
 * @param controller - receiving controller instance.
 * @param agent - Session owner.
 * @param request - terminal identity and dimensions.
 * @param profile - configured profile to launch.
 * @param signal - allocation cancellation.
 * @returns argv, environment and published terminal metadata.
 * @throws Error naming the profile when its executable cannot be resolved.
 */
async function profileLaunch(controller, agent, request, profile, signal) {
  const execution = controller.execution(agent)
  const cwd = await execution.workingDirectory.ensure(agent, signal)
  let executable
  try {
    executable = await execution.subprocess.resolveExecutable(profile.command, profile.env, signal)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`better-terminal: cannot start terminal "${profile.name}": command "${profile.command}" was not found (${detail})`)
  }
  const shell = {
    path: `${PROFILE_PREFIX}${profile.id}`,
    name: profile.name,
    args: [...profile.args],
  }
  return {
    argv: [executable, ...profile.args],
    // COLORTERM advertises 24-bit color to TUI programs; TERM itself is owned
    // by the terminal provider, and a profile may override any entry here.
    env: { COLORTERM: 'truecolor', ...profile.env, DSH_SESSION_ID: agent.id },
    info: {
      id: request.id,
      shell,
      title: shell.name,
      cwd,
      cols: request.cols,
      rows: request.rows,
      state: 'running',
      exitCode: null,
      origin: 'user',
      control: 'user',
    },
  }
}
