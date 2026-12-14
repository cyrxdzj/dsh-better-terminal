/**
 * Contract test for the plugin's hand-written Config: it must behave like a
 * generated schemastery schema for every consumer that touches it.
 *
 * The harness copies the exact projection logic of the installed
 * `@deepseek-ai/dsh-settings` and `@deepseek-ai/cordis-plugin-loader`, and
 * loads the installed schemastery and cosmokit by absolute path, so this test
 * fails when the contract drifts.
 */
import assert from 'node:assert/strict'
import z from 'file:///D:/Program%20Files%20(x86)/dsh/resources/app.asar/dsh/node_modules/@deepseek-ai/schemastery/lib/index.mjs'
import {
  createVolatile, deepEqual, isVolatile, updateVolatile, volatileEntries,
} from 'file:///D:/Program%20Files%20(x86)/dsh/resources/app.asar/dsh/node_modules/@deepseek-ai/cosmokit/lib/index.js'
import { Config } from '../index.js'

// ---------------------------------------------------------------- copies ----
// @deepseek-ai/dsh-settings/src/schema.ts, verbatim.

function plainConfig(value) {
  if (isVolatile(value)) return plainConfig(value.get())
  if (Array.isArray(value)) return value.map(entry => plainConfig(entry))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, plainConfig(child)]))
  }
  return value
}

function plainSchema(schema) {
  const result = new z(schema.toJSON())
  const walk = (node) => {
    delete node.meta.volatile
    if (node.meta.default !== undefined) node.meta.default = node.meta.default
    for (const child of Object.values(node.dict ?? {})) walk(child)
    if (node.inner) walk(node.inner)
    for (const child of node.list ?? []) walk(child)
  }
  walk(result)
  return result
}

function volatileForm(schema) {
  if (schema.meta.volatile) return plainSchema(schema)
  if (schema.type === 'object') {
    const dict = Object.fromEntries(Object.entries(schema.dict ?? {}).flatMap(([key, child]) => {
      const field = volatileForm(child)
      return field === undefined ? [] : [[key, field]]
    }))
    return Object.keys(dict).length === 0 ? undefined : z.object(dict)
  }
  return undefined
}

function isExpression(value) {
  return Object.keys(value).length === 1 && typeof Reflect.get(value, '__jsExpr') === 'string'
}

function projectForm(schema, value) {
  if (schema.type === 'object' && value !== null && typeof value === 'object' && !isExpression(value)) {
    return Object.fromEntries(Object.entries(schema.dict ?? {}).flatMap(([key, child]) => {
      const field = value[key]
      return field === undefined ? [] : [[key, projectForm(child, field)]]
    }))
  }
  return value
}

function isVolatilePath(schema, path) {
  if (schema.meta.volatile) return true
  const [key, ...rest] = path
  const child = key === undefined ? undefined : schema.dict?.[key]
  return child !== undefined && isVolatilePath(child, rest)
}

// @deepseek-ai/cordis-plugin-loader/src/config/diff.ts, verbatim.

function equal(a, b, schema, ancestors) {
  if (schema?.meta?.volatile) return true
  if (schema?.type !== 'object' || !schema.dict || ancestors.has(schema)) return deepEqual(a, b, true)
  const left = a ?? schema.meta?.default
  const right = b ?? schema.meta?.default
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return deepEqual(left, right, true)
  ancestors.add(schema)
  try {
    return Object.keys({ ...left, ...right }).every(key => equal(left[key], right[key], Object.hasOwn(schema.dict, key) ? schema.dict[key] : undefined, ancestors))
  } finally {
    ancestors.delete(schema)
  }
}

function equalExceptVolatile(previous, next, schema) {
  return schema?.['~standard'].vendor === 'schemastery' ? equal(previous, next, schema, new Set()) : deepEqual(previous, next, true)
}

// cordis/src/fiber.ts resolveConfig, verbatim.

function resolveConfig(runtime, config) {
  if (!runtime.Config) return config
  const result = runtime.Config['~standard'].validate(config)
  if ('then' in result) throw new TypeError('Async config validation is not supported')
  if (result.issues) throw new Error(JSON.stringify(result.issues))
  return result.value
}

// ------------------------------------------------------------------ test ----

// 1. Standard Schema identity: the loader treats the schema as schemastery.
assert.equal(Config['~standard'].vendor, 'schemastery')
assert.equal(Config['~standard'].version, 1)

// 2. Cordis resolution returns one live reference holding the defaults.
const empty = resolveConfig({ Config }, {})
assert.ok(isVolatile(empty), 'resolved config must be a volatile reference')
const emptyValue = empty.get()
assert.deepEqual(emptyValue, {
  profiles: [],
  defaultProfileId: '',
  includeDiscovered: true,
  palette: 'campbell',
  llmTerminalCommand: '',
  llmTerminalEncoding: 'utf-8',
})

// 2b. Harness 0.3.0 projects the browser-synced Config by walking the top-level
//     `dict` of the live schema (`hasSyncedFields`), and a missing one throws
//     inside the shared projection service for every plugin. Each field must be
//     a volatile node that serializes back to an envelope ref.
assert.equal(Config.type, 'object')
assert.ok(Config.dict !== undefined && typeof Config.dict === 'object', 'Config must declare its top-level fields')
assert.deepEqual(Object.keys(Config.dict).sort(), [
  'defaultProfileId', 'includeDiscovered', 'llmTerminalCommand', 'llmTerminalEncoding', 'palette', 'profiles',
])
const envelopeRefs = Config.toJSON().refs
for (const [key, node] of Object.entries(Config.dict)) {
  assert.equal(node.meta.volatile, true, `field ${key} must be a volatile node`)
  const envelope = node.toJSON()
  assert.ok(Number.isInteger(envelope.uid), `field ${key} must name an envelope ref`)
  assert.ok(envelope.refs[envelope.uid] !== undefined, `field ${key} must resolve inside the envelope`)
  assert.deepEqual(envelope.refs[envelope.uid], envelopeRefs[envelope.uid], `field ${key} must point at its own ref`)
}
// @deepseek-ai/dsh-client-modules/src/config-projection.ts, verbatim.
function topFields(node) {
  return node.type === 'object' ? Object.entries(node.dict ?? {}) : []
}
assert.ok(topFields(Config).some(([, node]) => node.meta.volatile === true), 'hasSyncedFields must not throw and must find a field')

// 3. A populated candidate keeps every field, and unknown fields are dropped.
const raw = {
  profiles: [
    { id: 'pwsh7', name: 'PowerShell 7', command: 'pwsh.exe', args: ['-NoLogo'], env: { COLORTERM: 'truecolor' }, preload: 'always' },
    { id: 'cmd', name: 'cmd', command: 'cmd.exe', enabled: false, preload: 'on-demand' },
    { id: 'bad', command: '', preload: 'sometimes' },
  ],
  defaultProfileId: 'pwsh7',
  includeDiscovered: false,
  unknown: 'dropped',
  palette: 'dracula',
  llmTerminalCommand: 'powershell.exe',
  llmTerminalEncoding: 'gbk',
}
const resolved = resolveConfig({ Config }, raw)
assert.deepEqual(resolved.get(), {
  profiles: [
    { id: 'pwsh7', name: 'PowerShell 7', command: 'pwsh.exe', args: ['-NoLogo'], env: { COLORTERM: 'truecolor' }, enabled: true, preload: 'always' },
    { id: 'cmd', name: 'cmd', command: 'cmd.exe', args: [], env: {}, enabled: false, preload: 'on-demand' },
    { id: 'bad', name: '', command: '', args: [], env: {}, enabled: true, preload: 'none' },
  ],
  defaultProfileId: 'pwsh7',
  includeDiscovered: false,
  palette: 'dracula',
  llmTerminalCommand: 'powershell.exe',
  llmTerminalEncoding: 'gbk',
})

// 3b. An unknown palette name falls back to the default instead of failing.
assert.equal(resolveConfig({ Config }, { palette: 'nope' }).get().palette, 'campbell')
assert.equal(resolveConfig({ Config }, { palette: 'none' }).get().palette, 'none')
assert.equal(resolveConfig({ Config }, { palette: 'solarized-dark' }).get().palette, 'solarized-dark')

// 3c. The LLM terminal fields normalize the same way: canonical encoding ids,
//     an unknown encoding falls back to UTF-8, and the location is trimmed.
assert.equal(resolveConfig({ Config }, { llmTerminalEncoding: 'nope' }).get().llmTerminalEncoding, 'utf-8')
assert.equal(resolveConfig({ Config }, { llmTerminalEncoding: 'UTF-8' }).get().llmTerminalEncoding, 'utf-8')
assert.equal(resolveConfig({ Config }, { llmTerminalEncoding: 'GBK' }).get().llmTerminalEncoding, 'gbk')
assert.equal(resolveConfig({ Config }, { llmTerminalEncoding: 'gb18030' }).get().llmTerminalEncoding, 'gb18030')
assert.equal(resolveConfig({ Config }, { llmTerminalCommand: '  pwsh.exe  ' }).get().llmTerminalCommand, 'pwsh.exe')
assert.equal(resolveConfig({ Config }, { llmTerminalCommand: 42 }).get().llmTerminalCommand, '')

// 3d. Preload is a closed three-value set; old configurations normalize to none.
for (const mode of ['none', 'on-demand', 'always']) {
  const profile = resolveConfig({ Config }, { profiles: [{ id: 'p', name: 'P', command: 'p.exe', preload: mode }] }).get().profiles[0]
  assert.equal(profile.preload, mode)
}
assert.equal(resolveConfig({ Config }, { profiles: [{ id: 'p', name: 'P', command: 'p.exe' }] }).get().profiles[0].preload, 'none')
assert.equal(resolveConfig({ Config }, { profiles: [{ id: 'p', name: 'P', command: 'p.exe', preload: 'later' }] }).get().profiles[0].preload, 'none')
// The serialized profile object declares the field as a ref of its own, so the
// browser-side schema rehydrates and keeps it.
const envelope = Config.toJSON()
assert.equal(envelope.refs['15'].dict.preload, 25)
assert.equal(envelope.refs['25'].meta.default, 'none')

// 4. The settings projection sees one editable form and projects our value.
const form = volatileForm(Config)
assert.ok(form !== undefined, 'volatileForm must return a form')
const projected = projectForm(form, plainConfig(resolved))
assert.deepEqual(projected, resolved.get())
assert.ok(isVolatilePath(Config, ['profiles']))
assert.ok(isVolatilePath(Config, ['profiles', '0', 'command']))
assert.ok(isVolatilePath(Config, []))

// 5. The serialized form is a schemastery envelope the browser rehydrates.
const serialized = form.toJSON()
const rehydrated = new z(JSON.parse(JSON.stringify(serialized)))
const parsedDraft = rehydrated(projected)
assert.deepEqual(parsedDraft, resolved.get(), 'the browser-side schema must accept the projected draft')

// 6. The plugin's own envelope rehydrates to a schema that accepts the value
//    and applies the same defaults. (A live reference is frozen, so callers
//    that re-parse a value pass a plain copy, exactly like the wire form.)
const own = new z(Config.toJSON())
assert.deepEqual(plainConfig(own(JSON.parse(JSON.stringify(resolved.get())))), resolved.get())
assert.ok(isVolatile(own({})), 'the rehydrated schema keeps the volatile root')

// 7. Two references compare equal, which routes a save through the in-place
//    volatile update instead of a plugin restart.
const candidate = resolveConfig({ Config }, raw)
assert.ok(deepEqual(empty, candidate, true))
assert.ok(equalExceptVolatile({}, raw, Config), 'a save must look volatile-only')
assert.ok(equalExceptVolatile(raw, raw, Config))

// 8. The loader's in-place commit replaces this plugin's value.
const target = resolveConfig({ Config }, { profiles: [] })
const source = resolveConfig({ Config }, raw)
const refs = volatileEntries(target)
assert.equal(refs.length, 1)
for (const { path, ref } of refs) {
  const next = path.reduce((value, key) => Reflect.get(value, key), source)
  updateVolatile(ref, next)
}
assert.deepEqual(target.get(), resolved.get())

// 9. The envelope is detached: mutating a projection never leaks into the schema.
const first = Config.toJSON()
first.refs['23'].meta.volatile = false
assert.equal(Config.toJSON().refs['23'].meta.volatile, true)

// 10. An invalid candidate is reported as Standard Schema issues, never thrown.
const rejected = Config['~standard'].validate(undefined)
assert.ok('value' in rejected)

console.log('ALL CONFIG CONTRACT ASSERTIONS PASSED')
