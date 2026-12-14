/**
 * Sidebar terminal preloading.
 *
 * Each configured profile with `preload: 'on-demand'` or `preload: 'always'`
 * may keep one *hidden* terminal in the Session's owner: a real PTY created
 * through the shipped controller for the profile's synthetic `bt:<id>` shell
 * path, but never shown in the terminal list, the roster stream, or a sidebar
 * tab. The hidden terminal lives under its own internal identity in
 * `owner.terminals`; when the person opens a terminal of that profile, the
 * controller creates an alias from the browser-requested identity to the hidden
 * one, so every later `attach` / `retain` / `close` / `rename` / `readScreen`
 * reaches the same PTY and process. The returned metadata and every snapshot or
 * state frame carry the requested identity instead of the internal one.
 *
 * The module owns no prototype methods: `index.js` installs the wrappers in the
 * right order (profile launch, palette, then preload) and passes the captured
 * originals in. That keeps the Gateway's source-described `@Remote` signatures
 * (parameter names and arity) in the Host half, where the existing patches
 * already live.
 *
 * Lifecycle summary:
 * - A Session becomes active through `watch`, `shells`, `create` or `close`.
 *   Preloading only ever starts for a Session that has a live Agent; an offline
 *   watched Session just keeps its state until an Agent becomes available.
 * - `on-demand` keeps a hidden terminal only while no visible terminal of that
 *   profile exists. `always` keeps one whenever the Session's terminal quota
 *   allows it and replenishes immediately after a takeover.
 * - A periodic `reconcile` (unref) notices configuration edits, cwd changes,
 *   hidden terminals that exited or were reclaimed by the controller's idle
 *   retention, and capacity that became available after a failure.
 * - Hidden terminals count against the controller's `maxTerminals`; when the
 *   quota is full no extra preload is started, and an ordinary "New terminal"
 *   retires an unclaimed hidden terminal to make room instead of failing.
 * - Unloading migrates every live alias back to its requested identity in
 *   `owner.terminals` before restoring the controller's methods, then closes
 *   whatever hidden terminals remain unclaimed. A terminal the person already
 *   took over is never killed by unload.
 */

/** Supported values of a profile's `preload` field. */
export const PRELOAD_MODES = Object.freeze(['none', 'on-demand', 'always'])

/** Default reconcile interval; tests may pass a shorter one. */
export const PRELOAD_RECONCILE_MS = 1000

/** Marker stored on the controller prototype; exposes the live manager to tests. */
export const PRELOAD = Symbol.for('dsh-better-terminal/preload')

/** Longest backoff between retries of a failed background preload. */
const MAX_RETRY_MS = 30_000

/**
 * Normalize one configured preload mode.
 * @param value - candidate value.
 * @returns a supported mode, or `none` for anything else.
 */
export function preloadMode(value) {
  return typeof value === 'string' && PRELOAD_MODES.includes(value) ? value : 'none'
}

/**
 * Build the launch-relevant fingerprint of one usable profile. Environment
 * entry order does not matter; name, command and argument order do.
 * @param profile - profile as returned by the profile reader.
 * @returns a stable signature string.
 */
export function profileSignature(profile) {
  const args = Array.isArray(profile?.args) ? profile.args.map(argument => String(argument)) : []
  const env = profile?.env !== null && typeof profile?.env === 'object' && !Array.isArray(profile.env)
    ? Object.entries(profile.env).map(([key, value]) => [String(key), String(value)]).sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    : []
  return JSON.stringify([String(profile?.id ?? ''), String(profile?.name ?? ''), String(profile?.command ?? ''), args, env])
}

/**
 * Wait for one promise while honoring a cancellation signal.
 * @param promise - work that keeps running after cancellation.
 * @param signal - optional cancellation.
 * @returns the promise's value.
 */
function raceAbort(promise, signal) {
  if (signal === undefined) return promise
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Aborted'))
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort)
      reject(signal.reason ?? new Error('Aborted'))
    }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value) },
      (error) => { signal.removeEventListener('abort', abort); reject(error) },
    )
  })
}

/**
 * Whether a thrown value reports the controller's terminal quota.
 * @param error - rejected value.
 * @returns true for `terminal/limit-reached`.
 */
function isLimitError(error) {
  if (error === null || typeof error !== 'object') return false
  if (Reflect.get(error, 'code') === 'terminal/limit-reached') return true
  const message = Reflect.get(error, 'message')
  return typeof message === 'string' && /terminal limit reached/iu.test(message)
}

/**
 * Create the preload extension for one installed controller.
 * @param options - captured originals, live configuration readers and diagnostics.
 * @returns the manager whose methods the prototype wrappers call.
 */
export function createPreloadManager(options) {
  const {
    controller: ctl,
    originals,
    profiles = () => [],
    findProfile = () => undefined,
    profileForRequest = () => undefined,
    agentService = () => undefined,
    warn = () => {},
    timerMs = PRELOAD_RECONCILE_MS,
    now = () => Date.now(),
  } = options ?? {}
  const reconcileMs = Number.isFinite(timerMs) && timerMs > 0 ? timerMs : PRELOAD_RECONCILE_MS
  const pluginAbort = new AbortController()
  const sessions = new Map()
  let disposed = false
  let disposeTask
  let timer
  let ticking = false

  // ------------------------------------------------------------ utilities ----

  const maxTerminals = () => {
    const value = Number(ctl?.config?.maxTerminals)
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 8
  }

  const notifyChanged = (sessionId) => {
    try {
      if (typeof ctl?.changed === 'function') ctl.changed(sessionId)
    } catch (error) {
      warn('better-terminal: notifying terminal watchers failed', error)
    }
  }

  const ownerOf = (sessionId) => {
    try {
      const owners = ctl?.owners
      return owners instanceof Map ? owners.get(sessionId) : undefined
    } catch {
      return undefined
    }
  }

  const liveAgentOf = (sessionId) => {
    try {
      const registry = agentService()
      if (registry === undefined || registry === null || typeof registry.get !== 'function') return undefined
      return registry.get(sessionId)
    } catch {
      return undefined
    }
  }

  const agentRegistryAvailable = () => {
    try {
      const registry = agentService()
      return registry !== undefined && registry !== null && typeof registry.get === 'function'
    } catch {
      return false
    }
  }

  const cwdTokenOf = (agent) => {
    try {
      if (agent === undefined || agent === null) return undefined
      const execution = typeof ctl?.execution === 'function' ? ctl.execution(agent) : undefined
      const workingDirectory = execution?.workingDirectory
      if (workingDirectory === undefined || workingDirectory === null || typeof workingDirectory.get !== 'function') return undefined
      return workingDirectory.get(agent.session)
    } catch {
      return undefined
    }
  }

  /**
   * Resolve the directory a fresh launch would use. The shipped profile launch
   * calls `workingDirectory.ensure`; comparing against that exact value keeps a
   * hidden terminal from being reused after the Session directory changed or
   * was recovered. A failed probe is reported rather than hidden, because a
   * terminal prepared for an unverifiable directory must not be taken over.
   * @param agent - live Session owner.
   * @param signal - cancellation.
   * @returns `{ cwd, failed }`; `cwd` is undefined when the provider exposes none.
   */
  const probeCwd = async (agent, signal) => {
    try {
      const execution = typeof ctl?.execution === 'function' ? ctl.execution(agent) : undefined
      const workingDirectory = execution?.workingDirectory
      if (workingDirectory === undefined || workingDirectory === null || typeof workingDirectory.ensure !== 'function') {
        return { cwd: undefined, failed: false }
      }
      const cwd = await workingDirectory.ensure(agent, signal)
      return { cwd: typeof cwd === 'string' ? cwd : undefined, failed: false }
    } catch (error) {
      if (signal?.aborted) throw error
      return { cwd: undefined, failed: true, error }
    }
  }

  const newHiddenId = (state) => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let suffix
      try {
        suffix = globalThis.crypto?.randomUUID?.()
      } catch {
        suffix = undefined
      }
      if (typeof suffix !== 'string' || suffix === '') {
        suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
      }
      const id = `bt-preload-${suffix}`
      if (!state.hiddenIds.has(id)) return id
    }
    return `bt-preload-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  }

  // ------------------------------------------------------------- sessions ----

  const createSessionState = (sessionId) => ({
    sessionId,
    agent: undefined,
    watchers: 0,
    disposed: false,
    /** Whether the controller owner existed at some point; absent afterwards means it was disposed. */
    hadOwner: false,
    abort: new AbortController(),
    /** profileId -> pending/ready hidden standby. */
    entries: new Map(),
    /** requestedId -> taken-over hidden terminal. */
    aliases: new Map(),
    /** hiddenId -> requestedId for every currently taken-over terminal. */
    hiddenToRequested: new Map(),
    /** Every internal identity ever created for this Session (until it is gone). */
    hiddenIds: new Set(),
    /** profileId -> last background failure, with backoff. */
    failures: new Map(),
    lock: Promise.resolve(),
    reconcileScheduled: false,
    reconcileAgain: false,
  })

  const sessionOf = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    let state = sessions.get(sessionId)
    if (state === undefined) {
      state = createSessionState(sessionId)
      sessions.set(sessionId, state)
    }
    return state
  }

  const withSessionLock = async (state, task) => {
    const previous = state.lock
    let release
    state.lock = new Promise((resolve) => { release = resolve })
    await previous
    try {
      return await task()
    } finally {
      release()
    }
  }

  const pruneHiddenIdsLocked = (state, owner) => {
    for (const hiddenId of [...state.hiddenIds]) {
      if (state.hiddenToRequested.has(hiddenId)) continue
      const present = owner !== undefined && (
        owner.terminals?.has(hiddenId) === true
        || owner.pending?.has(hiddenId) === true
        || owner.allocations?.has(hiddenId) === true
      )
      if (!present) {
        state.hiddenIds.delete(hiddenId)
        for (const entry of [...state.entries.values()]) {
          if (entry.hiddenId === hiddenId) state.entries.delete(entry.profileId)
        }
      }
    }
  }

  const aliasesOf = (state, requestedId) => state.aliases.get(requestedId)

  const aliasTarget = (sessionId, id) => {
    const state = sessions.get(sessionId)
    if (state === undefined || state.disposed) return { target: id, hiddenId: undefined, requestedId: id }
    const alias = aliasesOf(state, id)
    if (alias === undefined) return { target: id, hiddenId: undefined, requestedId: id }
    const owner = ownerOf(sessionId)
    const present = owner !== undefined && owner.terminals?.has(alias.hiddenId) === true
    if (!present) {
      // The terminal was closed, reclaimed, or its owner was disposed. Drop the
      // stale alias; the caller's fallback then behaves like the native lookup.
      state.aliases.delete(id)
      if (state.hiddenToRequested.get(alias.hiddenId) === id) state.hiddenToRequested.delete(alias.hiddenId)
      if (owner?.terminals?.has(alias.hiddenId) !== true) state.hiddenIds.delete(alias.hiddenId)
      notifyChanged(sessionId)
      return { target: id, hiddenId: undefined, requestedId: id }
    }
    return { target: alias.hiddenId, hiddenId: alias.hiddenId, requestedId: id }
  }

  // ----------------------------------------------------------- activation ----

  const activate = (agent) => {
    if (disposed) return
    const sessionId = agent?.id
    if (typeof sessionId !== 'string' || sessionId === '') return
    const state = sessionOf(sessionId)
    if (state.disposed) return
    state.agent = agent
    scheduleReconcile(sessionId)
  }

  const activateByWatch = (sessionId) => {
    if (disposed || typeof sessionId !== 'string' || sessionId === '') return undefined
    const state = sessionOf(sessionId)
    if (state.disposed) return undefined
    state.watchers += 1
    const live = liveAgentOf(sessionId)
    if (live !== undefined) state.agent = live
    scheduleReconcile(sessionId)
    return state
  }

  const cleanupState = (state) => {
    if (state.disposed) return
    state.disposed = true
    try { state.abort.abort(new Error('better-terminal: preload Session disposed')) } catch { /* already aborted */ }
    for (const entry of state.entries.values()) {
      entry.retiring = true
      try { entry.abort.abort(new Error('better-terminal: preload Session disposed')) } catch { /* already aborted */ }
    }
    state.entries.clear()
    state.aliases.clear()
    state.hiddenToRequested.clear()
    state.hiddenIds.clear()
    state.failures.clear()
    if (sessions.get(state.sessionId) === state) sessions.delete(state.sessionId)
  }

  const cleanupIfIdle = (state) => {
    if (state === undefined || state.disposed) return
    if (state.watchers > 0 || state.entries.size > 0 || state.aliases.size > 0) return
    const live = liveAgentOf(state.sessionId)
    const owner = ownerOf(state.sessionId)
    if (live !== undefined || owner !== undefined) return
    cleanupState(state)
  }

  // ------------------------------------------------------------ reconcile ----

  const visibleCount = (state, profileId, owner) => {
    if (owner === undefined) return 0
    const shellPath = `bt:${profileId}`
    let count = 0
    for (const [id, terminal] of owner.terminals ?? []) {
      if (state.hiddenIds.has(id) && !state.hiddenToRequested.has(id)) continue
      const info = terminal?.info
      if (info?.shell?.path === shellPath) count += 1
    }
    return count
  }

  const capacityCount = (state, owner) => {
    const ids = new Set(state.hiddenIds)
    if (owner !== undefined) {
      for (const id of owner.terminals?.keys?.() ?? []) ids.add(id)
      for (const id of owner.pending?.keys?.() ?? []) ids.add(id)
      for (const id of owner.allocations?.keys?.() ?? []) ids.add(id)
    }
    return ids.size
  }

  const hasCapacity = (state, owner) => capacityCount(state, owner) < maxTerminals()

  /**
   * Close one hidden terminal through the shipped close path. The owner guard
   * matters: an owner disposal already kills every terminal and its agent
   * context may no longer accept effects, so calling `close()` would recreate
   * an owner for a dead Session.
   * @param state - Session state owning the identity.
   * @param hiddenId - internal identity.
   * @param agent - live owner used for the close call.
   * @returns after cleanup, never throwing.
   */
  const closeHiddenTerminal = async (state, hiddenId, agent) => {
    const owner = ownerOf(state.sessionId)
    if (owner === undefined || owner.lifetime?.signal?.aborted === true) return
    const present = owner.terminals?.has(hiddenId) === true
      || owner.pending?.has(hiddenId) === true
      || owner.allocations?.has(hiddenId) === true
    if (!present || agent === undefined || agent === null) return
    try {
      await originals.close.call(ctl, agent, hiddenId)
    } catch (error) {
      warn('better-terminal: closing a hidden terminal failed', error)
    }
  }

  /**
   * Finish retiring one entry: wait for its allocation to settle, close the
   * hidden process if it committed, and forget the internal identity once the
   * owner no longer holds it.
   * @param state - Session state.
   * @param entry - entry removed from `state.entries`.
   * @param fallbackAgent - Agent to use when the entry has none.
   */
  const finishRetire = async (state, entry, fallbackAgent) => {
    entry.retiring = true
    try { entry.abort.abort(new Error('better-terminal: preload retired')) } catch { /* already aborted */ }
    try { await entry.promise } catch { /* failures are reported by the promise */ }
    await closeHiddenTerminal(state, entry.hiddenId, entry.agent ?? fallbackAgent)
    const owner = ownerOf(state.sessionId)
    const stillPresent = owner !== undefined && (
      owner.terminals?.has(entry.hiddenId) === true
      || owner.pending?.has(entry.hiddenId) === true
      || owner.allocations?.has(entry.hiddenId) === true
    )
    if (!stillPresent && state.hiddenToRequested.get(entry.hiddenId) === undefined) state.hiddenIds.delete(entry.hiddenId)
  }

  /**
   * Remove one unclaimed entry from the preload map and retire it.
   * @param state - Session state; caller holds the Session lock.
   * @param entry - entry to retire.
   * @param fallbackAgent - Agent for closing.
   * @returns after the hidden terminal is closed.
   */
  const retireEntryLocked = async (state, entry, fallbackAgent) => {
    if (state.entries.get(entry.profileId) === entry) state.entries.delete(entry.profileId)
    await finishRetire(state, entry, fallbackAgent)
  }

  /**
   * Start one hidden terminal for a profile. Called with the Session lock held;
   * the returned entry is registered synchronously so a concurrent `create`
   * can wait for it.
   * @param state - Session state.
   * @param profile - usable profile snapshot.
   * @param agent - live Session owner.
   * @returns the new entry.
   */
  const startPreloadLocked = (state, profile, agent) => {
    const signature = profileSignature(profile)
    const hiddenId = newHiddenId(state)
    const entry = {
      profileId: profile.id,
      name: profile.name,
      mode: profile.preload,
      signature,
      hiddenId,
      agent,
      terminal: undefined,
      cwd: undefined,
      claimedBy: undefined,
      retiring: false,
      abort: new AbortController(),
      promise: undefined,
    }
    state.entries.set(profile.id, entry)
    state.hiddenIds.add(hiddenId)
    state.hadOwner = true
    const maxCols = Number(ctl?.config?.maxCols)
    const maxRows = Number(ctl?.config?.maxRows)
    const cols = Math.max(2, Math.min(80, Number.isFinite(maxCols) && maxCols >= 2 ? maxCols : 80))
    const rows = Math.max(1, Math.min(24, Number.isFinite(maxRows) && maxRows >= 1 ? maxRows : 24))
    const signal = AbortSignal.any([pluginAbort.signal, state.abort.signal, entry.abort.signal])
    const request = { id: hiddenId, shellPath: `bt:${profile.id}`, cols, rows }
    entry.promise = (async () => {
      try {
        await originals.create.call(ctl, agent, request, signal)
        const owner = ownerOf(state.sessionId)
        const terminal = owner?.terminals?.get(hiddenId)
        if (terminal === undefined) throw new Error('the preloaded terminal did not commit')
        if (entry.retiring || state.disposed || disposed || pluginAbort.signal.aborted || state.abort.signal.aborted) {
          // The entry was superseded while allocating; its closer owns cleanup.
          return undefined
        }
        entry.terminal = terminal
        entry.cwd = terminal.info?.cwd
        const failure = state.failures.get(entry.profileId)
        if (failure !== undefined && failure.signature === entry.signature) state.failures.delete(entry.profileId)
        return terminal
      } catch (error) {
        if (!entry.retiring && !state.disposed && !disposed && !state.abort.signal.aborted && !pluginAbort.signal.aborted) {
          const limit = isLimitError(error)
          const previous = state.failures.get(entry.profileId)
          const attempts = previous !== undefined && previous.signature === entry.signature ? previous.attempts + 1 : 1
          const delay = limit ? reconcileMs : Math.min(reconcileMs * 2 ** (attempts - 1), MAX_RETRY_MS)
          state.failures.set(entry.profileId, {
            signature: entry.signature,
            mode: entry.mode,
            attempts,
            nextAt: now() + delay,
            cwd: cwdTokenOf(agent),
          })
          if (!limit && attempts === 1) {
            warn(`better-terminal: cannot preload terminal "${entry.name}"; it will be retried`, error)
          }
        }
        if (state.entries.get(entry.profileId) === entry) state.entries.delete(entry.profileId)
        const owner = ownerOf(state.sessionId)
        const present = owner !== undefined && (
          owner.terminals?.has(hiddenId) === true
          || owner.pending?.has(hiddenId) === true
          || owner.allocations?.has(hiddenId) === true
        )
        if (!present) state.hiddenIds.delete(hiddenId)
        return undefined
      }
    })()
    return entry
  }

  /**
   * Reconcile one Session: drop stale preloads, build missing ones, and leave
   * claimed entries to the `create` that claimed them.
   * @param sessionId - Session identity.
   * @returns after the decision and any required close completes.
   */
  const reconcileSession = async (sessionId) => {
    if (disposed) return
    const state = sessions.get(sessionId)
    if (state === undefined || state.disposed) return
    await withSessionLock(state, async () => {
      if (state.disposed || disposed) return
      let owner = ownerOf(sessionId)
      if (owner !== undefined && owner.lifetime?.signal?.aborted === true) {
        // The controller is disposing this owner. Keep the Session state (and
        // its hidden ids) until the owner is gone, so no hidden terminal can
        // leak into a list/watch call during teardown.
        return
      }
      if (owner !== undefined) state.hadOwner = true
      // A pending or committed entry implies an owner existed; if it is gone
      // now, the controller disposed the Session (or its owner) and there is
      // nothing left to preload for.
      if (owner === undefined && (state.hadOwner || state.entries.size > 0 || state.aliases.size > 0)) {
        cleanupState(state)
        return
      }
      const registryAvailable = agentRegistryAvailable()
      let live = liveAgentOf(sessionId)
      if (live !== undefined) {
        state.agent = live
      } else if (registryAvailable) {
        // The Agent is gone (or not live yet). An existing owner will be
        // disposed by the controller; an absent owner means there is nothing
        // left to preload for. A watched, not-yet-live Session keeps waiting.
        if (owner === undefined && (state.entries.size === 0 && state.aliases.size === 0)) {
          if (state.watchers === 0) cleanupState(state)
          return
        }
        if (owner !== undefined) return
        cleanupState(state)
        return
      } else {
        live = state.agent
      }
      if (live === undefined) {
        if (owner === undefined && state.entries.size === 0 && state.aliases.size === 0 && state.watchers === 0) cleanupState(state)
        return
      }

      // Stale aliases: the hidden terminal is no longer owned (reclaimed,
      // closed, or the owner was disposed).
      let aliasChanged = false
      for (const [requestedId, alias] of [...state.aliases]) {
        const present = owner !== undefined && (
          owner.terminals?.has(alias.hiddenId) === true
          || owner.pending?.has(alias.hiddenId) === true
          || owner.allocations?.has(alias.hiddenId) === true
        )
        if (present) continue
        state.aliases.delete(requestedId)
        if (state.hiddenToRequested.get(alias.hiddenId) === requestedId) state.hiddenToRequested.delete(alias.hiddenId)
        state.hiddenIds.delete(alias.hiddenId)
        aliasChanged = true
      }
      if (aliasChanged) notifyChanged(sessionId)
      pruneHiddenIdsLocked(state, owner)

      const available = profiles()
      const byId = new Map(available.map(profile => [profile.id, profile]))

      // Validate existing entries first. Claims are owned by their create.
      for (const entry of [...state.entries.values()]) {
        if (entry.claimedBy !== undefined || entry.retiring) continue
        const profile = byId.get(entry.profileId)
        let reason
        if (profile === undefined || profile.preload === 'none') {
          reason = 'profile'
        } else if (entry.signature !== profileSignature(profile)) {
          reason = 'changed'
        } else if (profile.preload === 'on-demand' && visibleCount(state, profile.id, owner) > 0) {
          reason = 'not-needed'
        } else if (entry.terminal !== undefined) {
          if (entry.terminal.info?.shell?.path !== `bt:${entry.profileId}`) {
            reason = 'changed'
          } else if (entry.terminal.info?.state !== 'running') {
            reason = 'state'
          } else {
            let probe
            try {
              probe = await probeCwd(live, AbortSignal.any([pluginAbort.signal, state.abort.signal]))
            } catch {
              if (disposed || state.disposed) return
              probe = { cwd: undefined, failed: true }
            }
            if (state.disposed) return
            if (!probe.failed && probe.cwd !== undefined && entry.cwd !== probe.cwd) reason = 'cwd'
          }
        }
        if (reason !== undefined) await retireEntryLocked(state, entry, live)
      }
      if (state.disposed) return
      // The owner may have been disposed while a close or cwd probe was awaited.
      const ownerAfter = ownerOf(sessionId)
      if (owner !== undefined && ownerAfter === undefined) {
        cleanupState(state)
        return
      }
      owner = ownerAfter

      // Build what the current configuration and visibility want.
      for (const profile of available) {
        if (profile.preload !== 'always' && profile.preload !== 'on-demand') continue
        if (state.entries.has(profile.id)) continue
        if (profile.preload === 'on-demand' && visibleCount(state, profile.id, owner) > 0) continue
        const signature = profileSignature(profile)
        let failure = state.failures.get(profile.id)
        if (failure !== undefined) {
          const token = cwdTokenOf(live)
          const stale = failure.signature !== signature
            || failure.mode !== profile.preload
            || (failure.cwd !== undefined && token !== undefined && token !== failure.cwd)
          if (stale) {
            state.failures.delete(profile.id)
            failure = undefined
          } else if (now() < failure.nextAt) continue
        }
        if (!hasCapacity(state, owner)) continue
        startPreloadLocked(state, profile, live)
      }

      // Forget failures for profiles that no longer want a preload.
      for (const [profileId, failure] of [...state.failures]) {
        const profile = byId.get(profileId)
        if (profile === undefined || profile.preload === 'none' || profileSignature(profile) !== failure.signature || failure.mode !== profile.preload) {
          state.failures.delete(profileId)
        }
      }
    })
  }

  const scheduleReconcile = (sessionId) => {
    if (disposed) return
    const state = sessions.get(sessionId)
    if (state === undefined || state.disposed) return
    if (state.reconcileScheduled) {
      state.reconcileAgain = true
      return
    }
    state.reconcileScheduled = true
    queueMicrotask(() => { void runScheduledReconcile(state) })
  }

  const runScheduledReconcile = async (state) => {
    try {
      do {
        state.reconcileAgain = false
        try {
          await reconcileSession(state.sessionId)
        } catch (error) {
          if (!disposed && !state.disposed) warn('better-terminal: reconciling terminal preload failed', error)
        }
      } while (state.reconcileAgain && !state.disposed && !disposed)
    } finally {
      state.reconcileScheduled = false
      if (state.reconcileAgain && !state.disposed && !disposed) scheduleReconcile(state.sessionId)
    }
  }

  /**
   * Reconcile every active Session once. Exposed for tests; the timer calls the
   * same path.
   * @returns after each Session made its decision.
   */
  const reconcileNow = async () => {
    for (const state of [...sessions.values()]) {
      if (disposed) return
      try {
        await reconcileSession(state.sessionId)
      } catch (error) {
        if (!disposed && !state.disposed) warn('better-terminal: reconciling terminal preload failed', error)
      }
    }
  }

  // ------------------------------------------------------------- takeover ----

  /**
   * Release a claim held by an aborted or failed create while keeping the
   * preload available to the next create.
   * @param state - Session state.
   * @param entry - claimed entry.
   * @param requestedId - identity that claimed it.
   */
  const releaseClaim = async (state, entry, requestedId) => {
    try {
      await withSessionLock(state, async () => {
        if (entry.claimedBy === requestedId) entry.claimedBy = undefined
      })
    } catch (error) {
      warn('better-terminal: releasing a preload claim failed', error)
    }
    scheduleReconcile(state.sessionId)
  }

  /**
   * Discard a claimed entry that can no longer serve the request.
   * @param state - Session state.
   * @param entry - entry to retire.
   * @param fallbackAgent - Agent for closing.
   * @param requestedId - claimant, if any.
   */
  const discardEntry = async (state, entry, fallbackAgent, requestedId) => {
    try {
      await withSessionLock(state, async () => {
        if (requestedId !== undefined && entry.claimedBy === requestedId) entry.claimedBy = undefined
        if (state.entries.get(entry.profileId) === entry) state.entries.delete(entry.profileId)
        entry.retiring = true
      })
      await finishRetire(state, entry, fallbackAgent)
    } catch (error) {
      warn('better-terminal: discarding an unusable preload failed', error)
    }
  }

  /**
   * Try to satisfy one create request from a hidden preload.
   * @param receiver - controller receiver of the original call.
   * @param agent - Session owner.
   * @param request - browser create request.
   * @param signal - allocation cancellation.
   * @param profile - profile the request resolves to.
   * @returns the requested-id metadata, or undefined to fall back to the shipped create.
   */
  const attemptTakeover = async (receiver, agent, request, signal, profile) => {
    const sessionId = agent.id
    const state = sessions.get(sessionId)
    if (state === undefined || state.disposed || disposed) return undefined
    const requestedId = request.id
    const signature = profileSignature(profile)
    const profileId = profile.id

    const claim = await withSessionLock(state, async () => {
      if (state.disposed || disposed) return { kind: 'none' }
      const owner = ownerOf(sessionId)
      if (owner !== undefined) state.hadOwner = true
      if (owner?.closedIds?.has(requestedId) === true) return { kind: 'none' }
      const existing = state.aliases.get(requestedId)
      if (existing !== undefined) {
        const terminal = owner?.terminals?.get(existing.hiddenId)
        if (terminal !== undefined && owner?.closedIds?.has(existing.hiddenId) !== true) {
          return { kind: 'existing', info: { ...terminal.info, id: requestedId } }
        }
        if (owner?.closedIds?.has(existing.hiddenId) === true) return { kind: 'none' }
        // The hidden terminal is gone without a close: drop the stale mapping.
        state.aliases.delete(requestedId)
        if (state.hiddenToRequested.get(existing.hiddenId) === requestedId) state.hiddenToRequested.delete(existing.hiddenId)
        state.hiddenIds.delete(existing.hiddenId)
        notifyChanged(sessionId)
      }
      if (owner?.terminals?.has(requestedId) === true || owner?.pending?.has(requestedId) === true) return { kind: 'none' }
      if (state.hiddenIds.has(requestedId)) return { kind: 'none' }
      // Re-resolve the request under the lock: a default-profile change between
      // the caller's lookup and this claim must not send the request to the
      // profile that used to be the default.
      const resolvedNow = profileForRequest(request.shellPath)
      if (resolvedNow === undefined || resolvedNow.id !== profileId || profileSignature(resolvedNow) !== signature) return { kind: 'none' }
      const entry = state.entries.get(profileId)
      if (entry === undefined || entry.retiring || entry.claimedBy !== undefined) return { kind: 'none' }
      if (entry.signature !== signature) return { kind: 'none' }
      if (owner?.closedIds?.has(entry.hiddenId) === true) return { kind: 'none' }
      entry.claimedBy = requestedId
      return { kind: 'claimed', entry }
    })
    if (claim.kind === 'existing') return claim.info
    if (claim.kind !== 'claimed') return undefined

    const entry = claim.entry
    /** @type {{ terminal?: object, invalid?: string }} */
    let validation = {}
    try {
      const terminal = await raceAbort(entry.promise, signal)
      if (terminal === undefined) {
        validation.invalid = 'failed'
      } else if (state.disposed || disposed) {
        validation.invalid = 'disposed'
      } else {
        const current = findProfile(entry.profileId)
        const owner = ownerOf(sessionId)
        if (current === undefined || profileSignature(current) !== entry.signature) {
          validation.invalid = 'changed'
        } else if (terminal.info?.shell?.path !== `bt:${entry.profileId}`) {
          validation.invalid = 'changed'
        } else if (terminal.info?.state !== 'running') {
          validation.invalid = 'state'
        } else if (owner === undefined || owner.lifetime?.signal?.aborted === true || owner.terminals?.get(entry.hiddenId) !== terminal) {
          validation.invalid = 'gone'
        } else {
          const probe = await probeCwd(agent, signal)
          if (signal?.aborted) throw signal.reason ?? new Error('Aborted')
          if (probe.failed) validation.invalid = 'cwd-unproven'
          else if (probe.cwd !== undefined && entry.cwd !== probe.cwd) validation.invalid = 'cwd'
          else validation.terminal = terminal
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        await releaseClaim(state, entry, requestedId)
        throw signal.reason ?? error
      }
      validation.invalid = 'error'
      warn('better-terminal: waiting for a preloaded terminal failed', error)
    }

    if (validation.invalid !== undefined) {
      if (['failed', 'disposed', 'gone', 'cwd-unproven', 'error'].includes(validation.invalid)) {
        // The entry already removed itself, the Session is going away, or the
        // owner is disposing; just release the claim and let the caller fall
        // back to the shipped create.
        await withSessionLock(state, async () => {
          if (entry.claimedBy === requestedId) entry.claimedBy = undefined
        }).catch(() => {})
        scheduleReconcile(sessionId)
      } else {
        await discardEntry(state, entry, agent, requestedId)
      }
      return undefined
    }
    const terminal = validation.terminal

    const outcome = await withSessionLock(state, async () => {
      if (state.disposed || disposed) return { kind: 'discard' }
      const owner = ownerOf(sessionId)
      if (owner === undefined || owner.lifetime?.signal?.aborted === true) return { kind: 'discard' }
      if (owner.closedIds?.has(requestedId) === true) return { kind: 'release' }
      if (state.entries.get(profileId) !== entry || entry.retiring) return { kind: 'discard' }
      if (owner.terminals?.get(entry.hiddenId) !== terminal) return { kind: 'discard' }
      if (terminal.info?.state !== 'running') return { kind: 'discard' }
      const current = findProfile(entry.profileId)
      const resolvedNow = profileForRequest(request.shellPath)
      if (current === undefined || profileSignature(current) !== entry.signature
        || resolvedNow === undefined || resolvedNow.id !== profileId || profileSignature(resolvedNow) !== entry.signature) {
        return { kind: 'discard' }
      }
      state.entries.delete(profileId)
      entry.claimedBy = undefined
      entry.taken = true
      state.failures.delete(profileId)
      state.aliases.set(requestedId, { hiddenId: entry.hiddenId, profileId })
      state.hiddenToRequested.set(entry.hiddenId, requestedId)
      return { kind: 'taken', info: { ...terminal.info, id: requestedId } }
    })

    if (outcome.kind === 'taken') {
      notifyChanged(sessionId)
      scheduleReconcile(sessionId)
      return outcome.info
    }
    if (outcome.kind === 'release') {
      await releaseClaim(state, entry, requestedId)
      return undefined
    }
    await discardEntry(state, entry, agent, requestedId)
    return undefined
  }

  // --------------------------------------------------------- make-room -------

  /**
   * Retire unclaimed hidden terminals until the Session has room for one more
   * user or agent terminal. Never touches a claimed entry or a visible
   * terminal, and never raises the quota.
   * @param state - Session state; caller holds its lock.
   * @param agent - live Session owner.
   * @returns after enough hidden terminals are gone (or none are left to evict).
   */
  const makeRoomLocked = async (state, agent) => {
    let guard = 0
    while (guard < 64) {
      guard += 1
      const owner = ownerOf(state.sessionId)
      if (owner === undefined || owner.lifetime?.signal?.aborted === true) return
      pruneHiddenIdsLocked(state, owner)
      if (hasCapacity(state, owner)) return
      const victim = [...state.entries.values()].find(entry => entry.claimedBy === undefined && !entry.retiring)
      if (victim === undefined) return
      state.entries.delete(victim.profileId)
      await finishRetire(state, victim, agent)
    }
  }

  // ---------------------------------------------------------- operations -----

  /**
   * Full hosted `create`: wait for or take over a preload, then fall back to the
   * shipped allocation when there is none. Preload failures never fail the
   * person's terminal creation.
   * @param receiver - controller receiver.
   * @param agent - Session owner.
   * @param request - browser create request.
   * @param signal - allocation cancellation.
   * @returns the committed terminal metadata under the requested identity.
   */
  const create = async (receiver, agent, request, signal) => {
    try { activate(agent) } catch (error) { warn('better-terminal: activating a Session for preload failed', error) }
    if (!disposed) {
      let profile
      let valid = false
      try {
        const shellPathOk = request !== null && typeof request === 'object'
          && (request.shellPath === undefined || typeof request.shellPath === 'string')
        const idOk = typeof request?.id === 'string' && /^[\w-]{1,128}$/u.test(request.id)
        const maxCols = Number(ctl?.config?.maxCols)
        const maxRows = Number(ctl?.config?.maxRows)
        // Mirror the shipped create() validation so a malformed request still
        // fails with the controller's own error instead of taking over a PTY.
        const dimsOk = Number.isSafeInteger(request?.cols) && request.cols >= 2
          && (!Number.isFinite(maxCols) || request.cols <= maxCols)
          && Number.isSafeInteger(request?.rows) && request.rows >= 1
          && (!Number.isFinite(maxRows) || request.rows <= maxRows)
        valid = shellPathOk && idOk && dimsOk
        if (valid) profile = profileForRequest(request.shellPath)
      } catch (error) {
        warn('better-terminal: resolving a profile for preload failed', error)
      }
      if (profile !== undefined && valid && (profile.preload === 'on-demand' || profile.preload === 'always')) {
        try {
          const taken = await attemptTakeover(receiver, agent, request, signal, profile)
          if (taken !== undefined) return taken
        } catch (error) {
          if (signal?.aborted) throw signal.reason ?? error
          warn('better-terminal: taking over a preloaded terminal failed', error)
        }
      }
    }

    // Fallback: make room by retiring hidden standbys, then run the shipped
    // create while holding the Session lock so a background reconcile cannot
    // consume the freed slot.
    const state = sessions.get(agent?.id)
    if (state !== undefined && !state.disposed && !disposed) {
      try {
        return await withSessionLock(state, async () => {
          try { await makeRoomLocked(state, agent) } catch (error) { warn('better-terminal: freeing room for a terminal failed', error) }
          const info = await originals.create.call(receiver, agent, request, signal)
          state.hadOwner = true
          return info
        })
      } finally {
        scheduleReconcile(agent?.id)
      }
    }
    try {
      return await originals.create.call(receiver, agent, request, signal)
    } finally {
      scheduleReconcile(agent?.id)
    }
  }

  /**
   * Hosted `close`: translate an alias, close the hidden process, and only then
   * drop the alias. A requested identity is marked closed up front, matching
   * the shipped controller's rule that a closed identity stays closed even if
   * cleanup has to be retried.
   * @param receiver - controller receiver.
   * @param agent - Session owner.
   * @param id - requested identity (or a plain terminal identity).
   * @returns after the shipped close settles.
   */
  const close = async (receiver, agent, id) => {
    try { activate(agent) } catch (error) { warn('better-terminal: activating a Session for preload failed', error) }
    const sessionId = agent?.id
    const state = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined
    let alias
    let removedStaleAlias = false
    if (state !== undefined && !state.disposed) {
      alias = state.aliases.get(id)
      if (alias !== undefined) {
        const owner = ownerOf(sessionId)
        const present = owner !== undefined && (
          owner.terminals?.has(alias.hiddenId) === true
          || owner.pending?.has(alias.hiddenId) === true
          || owner.allocations?.has(alias.hiddenId) === true
        )
        if (!present) {
          state.aliases.delete(id)
          if (state.hiddenToRequested.get(alias.hiddenId) === id) state.hiddenToRequested.delete(alias.hiddenId)
          state.hiddenIds.delete(alias.hiddenId)
          alias = undefined
          removedStaleAlias = true
        } else {
          try { owner.closedIds?.add(id) } catch { /* not iterable? nothing to do */ }
        }
      }
    }
    if (removedStaleAlias) notifyChanged(sessionId)
    const target = alias?.hiddenId ?? id
    try {
      await originals.close.call(receiver, agent, target)
    } catch (error) {
      // Keep the alias so a retry reaches the same hidden process.
      throw error
    }
    if (alias !== undefined && state !== undefined) {
      if (state.aliases.get(id)?.hiddenId === alias.hiddenId) {
        state.aliases.delete(id)
        if (state.hiddenToRequested.get(alias.hiddenId) === id) state.hiddenToRequested.delete(alias.hiddenId)
        const owner = ownerOf(sessionId)
        const stillPresent = owner !== undefined && (
          owner.terminals?.has(alias.hiddenId) === true
          || owner.pending?.has(alias.hiddenId) === true
          || owner.allocations?.has(alias.hiddenId) === true
        )
        if (stillPresent) state.hiddenIds.add(alias.hiddenId)
        else state.hiddenIds.delete(alias.hiddenId)
        notifyChanged(sessionId)
      }
    }
    scheduleReconcile(sessionId)
  }

  /**
   * Hosted `list`: hide untaken hidden terminals and report taken ones under
   * the identity the browser knows.
   * @param receiver - controller receiver.
   * @param sessionId - Session identity.
   * @returns visible terminal metadata.
   */
  const list = (receiver, sessionId) => {
    const infos = originals.list.call(receiver, sessionId)
    const state = sessions.get(sessionId)
    // Keep filtering while an unload is closing hidden standbys: the state
    // stays in the map until every hidden process is gone.
    if (state === undefined) return infos
    try {
      const result = []
      for (const info of infos) {
        const id = info?.id
        if (!state.hiddenIds.has(id)) {
          result.push(info)
          continue
        }
        const requestedId = state.hiddenToRequested.get(id)
        if (requestedId === undefined) continue
        result.push(info.id === requestedId ? info : { ...info, id: requestedId })
      }
      return result
    } catch (error) {
      warn('better-terminal: filtering hidden terminals from the list failed', error)
      return infos
    }
  }

  /**
   * Resolve a browser-facing identity to the hidden one for a controller
   * lookup. Stale aliases are dropped.
   * @param agent - Session owner (or a Session id).
   * @param id - requested identity.
   * @returns the identity to pass to the shipped controller.
   */
  const resolveTerminalId = (agent, id) => {
    try {
      const sessionId = typeof agent === 'string' ? agent : agent?.id
      if (typeof sessionId !== 'string') return id
      return aliasTarget(sessionId, id).target
    } catch (error) {
      warn('better-terminal: translating a terminal identity failed', error)
      return id
    }
  }

  /**
   * Hosted `retain`: translate the identity; the returned stream is unchanged.
   * @param receiver - controller receiver.
   * @param sessionId - Session identity.
   * @param id - requested identity.
   * @param signal - stream cancellation.
   * @returns the shipped retain stream.
   */
  const retain = (receiver, sessionId, id, signal) => {
    const target = aliasTarget(sessionId, id).target
    return originals.retain.call(receiver, sessionId, target, signal)
  }

  /**
   * Hosted `attach`: translate the identity and rewrite the identity inside
   * screen snapshots and state frames to the one the browser requested.
   * @param receiver - controller receiver.
   * @param agent - Session owner.
   * @param id - requested identity.
   * @param signal - attachment cancellation.
   * @returns the attachment stream.
   */
  const attach = (receiver, agent, id, signal) => {
    const sessionId = agent?.id
    const resolved = typeof sessionId === 'string' ? aliasTarget(sessionId, id) : { target: id, hiddenId: undefined, requestedId: id }
    const stream = originals.attach.call(receiver, agent, resolved.target, signal)
    if (resolved.hiddenId === undefined) return stream
    const hiddenId = resolved.hiddenId
    const requestedId = resolved.requestedId
    return (async function* rewriteIdentity() {
      for await (const frame of stream) {
        try {
          if ((frame?.type === 'snapshot' || frame?.type === 'state') && frame.info?.id === hiddenId) {
            yield { ...frame, info: { ...frame.info, id: requestedId } }
            continue
          }
        } catch {
          // Fall through to the untouched frame.
        }
        yield frame
      }
    })()
  }

  /**
   * Hosted `watch`: activate the watched Session and forward the shipped roster
   * stream (whose `list()` call already goes through the hidden filter).
   * @param receiver - controller receiver.
   * @param sessionId - watched Session.
   * @param signal - stream cancellation.
   * @returns the roster stream.
   */
  const watch = (receiver, sessionId, signal) => {
    let state
    try {
      state = activateByWatch(sessionId)
    } catch (error) {
      warn('better-terminal: activating a watched Session for preload failed', error)
    }
    const stream = originals.watch.call(receiver, sessionId, signal)
    return (async function* forwardRoster() {
      try {
        yield* stream
      } finally {
        if (state !== undefined) {
          state.watchers = Math.max(0, state.watchers - 1)
          try { cleanupIfIdle(state) } catch { /* idle cleanup is best-effort */ }
        }
      }
    })()
  }

  /**
   * Hosted `openForAgent`: give an Agent terminal room by retiring hidden
   * standbys rather than letting them push the Agent over the quota. The
   * shipped method still decides Agent limits and sandbox rules.
   * @param receiver - controller receiver.
   * @param agent - Session owner.
   * @param request - agent terminal request.
   * @param signal - allocation cancellation.
   * @returns the Agent terminal handle.
   */
  const openForAgent = async (receiver, agent, request, signal) => {
    const sessionId = agent?.id
    const state = typeof sessionId === 'string' ? sessions.get(sessionId) : undefined
      if (state === undefined || state.disposed || disposed || typeof originals.openForAgent !== 'function') {
        if (typeof originals.openForAgent !== 'function') return undefined
        return originals.openForAgent.call(receiver, agent, request, signal)
      }
    try {
      return await withSessionLock(state, async () => {
        try { await makeRoomLocked(state, agent) } catch (error) { warn('better-terminal: freeing room for an Agent terminal failed', error) }
        return await originals.openForAgent.call(receiver, agent, request, signal)
      })
    } finally {
      scheduleReconcile(sessionId)
    }
  }

  // ------------------------------------------------------------- unload -----

  /**
   * Move every still-live taken-over terminal from its hidden key back to the
   * requested key, rewriting its public metadata. A terminal whose close is
   * already in flight stays where the in-flight close expects it.
   * @param state - Session state.
   * @returns whether any alias moved.
   */
  const migrateAliases = (state) => {
    const owner = ownerOf(state.sessionId)
    let moved = false
    for (const [requestedId, alias] of [...state.aliases]) {
      const hiddenId = alias.hiddenId
      const terminal = owner?.terminals?.get(hiddenId)
      const closing = owner?.closedIds?.has(hiddenId) === true
      const stillPresent = owner !== undefined && (
        owner.terminals?.has(hiddenId) === true
        || owner.pending?.has(hiddenId) === true
        || owner.allocations?.has(hiddenId) === true
      )
      if (terminal !== undefined && !closing && owner?.lifetime?.signal?.aborted !== true && owner?.terminals?.has(requestedId) !== true) {
        owner.terminals.delete(hiddenId)
        try { terminal.info = { ...terminal.info, id: requestedId } } catch { /* leave metadata as is */ }
        owner.terminals.set(requestedId, terminal)
        moved = true
        state.hiddenIds.delete(hiddenId)
      } else if (!stillPresent) {
        state.hiddenIds.delete(hiddenId)
      }
      state.aliases.delete(requestedId)
      if (state.hiddenToRequested.get(hiddenId) === requestedId) state.hiddenToRequested.delete(hiddenId)
    }
    if (moved) notifyChanged(state.sessionId)
  }

  /**
   * Stop the timer, migrate aliases, close every remaining hidden terminal,
   * and forget the Sessions. Called before the Host restores the prototype
   * methods and the palette attachment wrap.
   * @returns after cleanup settles; never throws.
   */
  const dispose = () => {
    if (disposeTask !== undefined) return disposeTask
    disposed = true
    try { pluginAbort.abort(new Error('better-terminal: preload extension disposed')) } catch { /* already aborted */ }
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
    disposeTask = (async () => {
      for (const state of [...sessions.values()]) {
        try { migrateAliases(state) } catch (error) { warn('better-terminal: restoring taken-over terminal identities failed', error) }
      }
      const tasks = []
      for (const state of [...sessions.values()]) {
        if (state.disposed) continue
        state.disposed = true
        try { state.abort.abort(new Error('better-terminal: preload Session disposed')) } catch { /* already aborted */ }
        const entries = [...state.entries.values()]
        state.entries.clear()
        const entryHidden = new Set(entries.map(entry => entry.hiddenId))
        for (const entry of entries) {
          entry.retiring = true
          try { entry.abort.abort(new Error('better-terminal: preload extension disposed')) } catch { /* already aborted */ }
          tasks.push((async () => {
            try { await entry.promise } catch { /* reported by the promise */ }
            await closeHiddenTerminal(state, entry.hiddenId, entry.agent ?? state.agent)
            state.hiddenIds.delete(entry.hiddenId)
          })())
        }
        for (const hiddenId of [...state.hiddenIds]) {
          if (entryHidden.has(hiddenId) || state.hiddenToRequested.has(hiddenId)) continue
          tasks.push((async () => {
            await closeHiddenTerminal(state, hiddenId, state.agent)
            state.hiddenIds.delete(hiddenId)
          })())
        }
      }
      await Promise.allSettled(tasks)
      for (const state of [...sessions.values()]) {
        state.entries.clear()
        state.aliases.clear()
        state.hiddenToRequested.clear()
        state.hiddenIds.clear()
        state.failures.clear()
      }
      sessions.clear()
    })()
    return disposeTask
  }

  // Start the unref'd reconciler. Tests can drive `reconcileNow()` directly and
  // still observe the timer by editing the configuration.
  timer = setInterval(() => {
    if (ticking || disposed) return
    ticking = true
    void reconcileNow().finally(() => { ticking = false })
  }, reconcileMs)
  if (typeof timer?.unref === 'function') timer.unref()

  return {
    /** Whether this manager was constructed with every required original. */
    supported: ['create', 'close', 'list', 'retain', 'attach', 'watch'].every(name => typeof originals?.[name] === 'function') && ctl?.owners instanceof Map,
    activate,
    create,
    close,
    list,
    retain,
    attach,
    watch,
    openForAgent,
    resolveTerminalId,
    reconcileNow,
    dispose,
    /** Diagnostic accessor used by tests to inspect one Session's hidden state. */
    inspect(sessionId) {
      const state = sessions.get(sessionId)
      if (state === undefined) return undefined
      return {
        profileIds: [...state.entries.keys()],
        entries: [...state.entries.values()].map(entry => ({
          profileId: entry.profileId,
          hiddenId: entry.hiddenId,
          ready: entry.terminal !== undefined,
          claimedBy: entry.claimedBy,
          retiring: entry.retiring,
          cwd: entry.cwd,
        })),
        hiddenIds: [...state.hiddenIds],
        aliases: [...state.aliases.entries()].map(([requestedId, alias]) => ({ requestedId, hiddenId: alias.hiddenId, profileId: alias.profileId })),
        failures: [...state.failures.keys()],
        agent: state.agent,
      }
    },
  }
}
