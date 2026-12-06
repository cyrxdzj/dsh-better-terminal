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
 *
 * Both extensions are prototype methods that the Typert Gateway resolves by
 * name on every call, so the browser half keeps working against the untouched
 * `terminal` Remote namespace.
 *
 * The package deliberately imports nothing: a plugin installed from a linked
 * checkout resolves modules from its own directory, where the harness's
 * packages are not reachable. `Config` therefore carries the same contract a
 * generated schemastery schema would: the Standard Schema `validate` Cordis
 * resolves config with, the metadata the settings projection reads, and the
 * serialized envelope the browser rehydrates. It is one live reference, so a
 * save in Settings updates this plugin's value in place instead of restarting
 * it, and the next terminal picks the new profile list up.
 */

/** Marker prefix of a synthetic shell path that names one configured profile. */
const PROFILE_PREFIX = 'bt:'

/** Marker stored on the controller prototype, so one Host patches it once. */
const PATCH = Symbol.for('dsh-better-terminal/controller-patch')

/** Installed originals, kept on the prototype while the patch is live. */
const ORIGINAL = Symbol.for('dsh-better-terminal/controller-original')

/** Write channel of the harness's shared volatile-reference protocol. */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/**
 * Serialized schemastery envelope of the configuration shape. The settings
 * projection and the browser both rehydrate a schema from it, so it must stay
 * a plain JSON value describing exactly the fields {@link normalizeConfig}
 * returns.
 */
const CONFIG_JSON = {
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
    15: { type: 'object', meta: { default: {} }, dict: { id: 1, name: 3, command: 5, args: 8, env: 12, enabled: 14 } },
    17: { type: 'array', meta: { default: [] }, inner: 15 },
    19: { type: 'string', meta: { default: '' } },
    21: { type: 'boolean', meta: { default: true } },
    23: { type: 'object', meta: { default: {}, volatile: true }, dict: { profiles: 17, defaultProfileId: 19, includeDiscovered: 21 } },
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
    })
  }
  return profiles
}

/**
 * Normalize one configuration candidate, as the schema contract requires.
 * @param raw - raw configuration.
 * @returns profiles, default identity and the discovered-shell flag.
 */
function normalizeConfig(raw) {
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    profiles: parseProfiles(source.profiles),
    defaultProfileId: text(source.defaultProfileId),
    includeDiscovered: source.includeDiscovered !== false,
  }
}

/**
 * Configuration schema of this plugin.
 *
 * `validate` is the Standard Schema entry Cordis resolves plugin config with;
 * `toJSON` is the serialized schemastery envelope the settings projection and
 * the browser rehydrate. The reference is volatile as a whole, so the loader
 * commits a save in place instead of restarting the plugin.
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

  ctx.effect(() => install(ctx), 'better-terminal: terminal controller extension')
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
 * @param ctx - Host context owning the terminal controller.
 * @returns the disposer restoring the original methods.
 */
function install(ctx) {
  const service = ctx.get('terminalController')
  if (service === undefined || service === null) return () => {}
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

  // Parameter names stay `agent`/`signal`, because the Gateway derives the wire
  // signature of a source-described method from the method's own source text.
  function shells(agent, signal) {
    return extendShells(this, originalShells, agent, signal)
  }

  function userLaunch(agent, request, signal) {
    return launchProfile(this, originalUserLaunch, agent, request, signal)
  }

  Object.defineProperty(prototype, PATCH, { value: true, configurable: true, writable: true })
  Object.defineProperty(prototype, ORIGINAL, {
    value: { shells: originalShells, userLaunch: originalUserLaunch },
    configurable: true,
    writable: true,
  })
  Object.defineProperty(prototype, 'shells', { value: shells, configurable: true, writable: true })
  Object.defineProperty(prototype, 'userLaunch', { value: userLaunch, configurable: true, writable: true })

  return () => {
    if (prototype[PATCH] !== true) return
    const originals = prototype[ORIGINAL]
    if (originals !== undefined && typeof originals.shells === 'function') {
      Object.defineProperty(prototype, 'shells', { value: originals.shells, configurable: true, writable: true })
    }
    if (originals !== undefined && typeof originals.userLaunch === 'function') {
      Object.defineProperty(prototype, 'userLaunch', { value: originals.userLaunch, configurable: true, writable: true })
    }
    Reflect.deleteProperty(prototype, PATCH)
    Reflect.deleteProperty(prototype, ORIGINAL)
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
 * Launch a configured profile, or fall back to the shipped launch path.
 * @param controller - receiving controller instance.
 * @param originalUserLaunch - the shipped implementation.
 * @param agent - Session owner supplied by the Gateway.
 * @param request - terminal identity and dimensions.
 * @param signal - allocation cancellation.
 * @returns the launch description consumed by the controller's spawn path.
 */
async function launchProfile(controller, originalUserLaunch, agent, request, signal) {
  const profiles = enabledProfiles()
  if (profiles.length === 0) return originalUserLaunch.call(controller, agent, request, signal)
  const requested = typeof request?.shellPath === 'string' ? request.shellPath : undefined
  const profile = requested === undefined
    ? defaultProfile(profiles)
    : requested.startsWith(PROFILE_PREFIX)
      // The profile list can change between discovery and launch; a stale
      // identity falls back to the configured default instead of failing.
      ? profiles.find(candidate => `${PROFILE_PREFIX}${candidate.id}` === requested) ?? defaultProfile(profiles)
      : undefined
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
