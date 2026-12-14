/**
 * Local harness for the browser half: loads `client.js` the way the page's
 * module table does, renders the settings page against a fake configuration
 * form, and drives its actions. It catches contract mistakes without a browser.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')

// ------------------------------------------------------------ fake page ----

let loaded
const elements = []

/** Fake React element factory; function components render on demand. */
const React = {
  createElement(type, props, ...children) {
    const element = { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } }
    elements.push(element)
    return element
  },
  Fragment: 'fragment',
  useSyncExternalStore(subscribe, getSnapshot) {
    return getSnapshot()
  },
}

globalThis.window = {
  __ModuleLoader__: {
    load(entry) { loaded = entry },
  },
}
globalThis.localStorage = {
  store: new Map(),
  getItem(key) { return this.store.get(key) ?? null },
  setItem(key, value) { this.store.set(key, value) },
  removeItem(key) { this.store.delete(key) },
}

new Function('window', source)(globalThis.window)
assert.equal(loaded.id, 'dsh-better-terminal', 'module id must equal the package name')
const plugin = loaded.factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected import ${name}`)
})
assert.deepEqual(plugin.inject, ['slots', 'locale', 'configForms'])

// ------------------------------------------------------------- fake host ----

const formState = {
  status: 'loading',
  value: undefined,
  revision: undefined,
  writable: true,
}
const listeners = new Set()
/** Operations of the most recent configuration-form mutation. */
let lastFormOps = []

/** Publish an out-of-band form change, as the settings mirror does. */
function notify() {
  for (const listener of [...listeners]) listener()
}

const form = {
  getSnapshot: () => formState,
  subscribe(listener) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  async mutate(ops) {
    lastFormOps = ops
    const next = { ...(formState.value ?? {}) }
    for (const op of ops) if (op.op === 'set') next[op.path[0]] = op.value
    formState.value = next
    formState.status = 'ready'
    formState.revision = (formState.revision ?? 0) + 1
    notify()
    return true
  },
}

/** The application theme namespace that owns the terminal font. */
const themeState = { status: 'ready', value: { terminalFontFamily: '' }, revision: 1, writable: true }
const themeListeners = new Set()

function notifyTheme() {
  for (const listener of [...themeListeners]) listener()
}

const themeForm = {
  getSnapshot: () => themeState,
  subscribe(listener) {
    themeListeners.add(listener)
    return () => { themeListeners.delete(listener) }
  },
  async mutate(ops) {
    const next = { ...(themeState.value ?? {}) }
    for (const op of ops) if (op.op === 'set') next[op.path[0]] = op.value
    themeState.value = next
    themeState.revision += 1
    notifyTheme()
    return true
  },
}

let dictionaries
const registrations = new Map()
const effects = []
const ctx = {
  logger: { warn: (...args) => { throw new Error(`unexpected warning: ${args.join(' ')}`) } },
  locale: {
    bind: () => key => (dictionaries?.zh?.[key] ?? `missing:${key}`),
    register: (ns, dicts) => { dictionaries = dicts; return () => {} },
  },
  effect(callback) {
    effects.push(callback())
  },
  slots: {
    inject(name, callback) {
      return callback()
    },
    register(options, component) {
      registrations.set(options.name, { options, component })
      return () => {}
    },
  },
  configForms: {
    get: (entryId) => {
      if (entryId === 'ui-theme') return themeForm
      assert.equal(entryId, 'better-terminal')
      return form
    },
    describe: () => ({ ensure: async () => {} }),
  },
  get: () => undefined,
}

plugin.apply(ctx)

const registration = registrations.get('settings.section')
assert.ok(registration !== undefined, 'the settings section must be registered')

// ------------------------------------------------------------ assertions ----

// 1. Locale dictionaries carry the same keys, and the nav label resolves.
assert.ok(dictionaries.zh !== undefined && dictionaries.en !== undefined)
assert.deepEqual(Object.keys(dictionaries.en).sort(), Object.keys(dictionaries.zh).sort())
assert.equal(registration.options.id, 'better-terminal')
assert.equal(registration.options.locale, 'better-terminal')
assert.equal(typeof registration.options.label, 'function')
assert.equal(registration.options.label(), '终端')

// The navigation glyph addresses the same section id and draws in the nav color.
const icon = registrations.get('settings.section.icon')
assert.ok(icon !== undefined, 'the navigation icon must be registered')
assert.equal(icon.options.id, 'better-terminal')
const glyph = icon.component({ size: 16, active: true })
assert.equal(glyph.type, 'svg')
assert.equal(glyph.props.width, 16)

const face = registration.options.inject()
assert.equal(typeof face.save, 'function')
assert.equal(typeof face.discard, 'function')
assert.equal(typeof face.mutateDraft, 'function')
assert.equal(typeof face.reload, 'function')

/** Render the page the way the slot framework would. */
function render() {
  const t = ctx.locale.bind('better-terminal')
  return registration.component({
    close: () => {},
    t,
    save: face.save,
    discard: face.discard,
    mutateDraft: face.mutateDraft,
    reload: face.reload,
  })
}

/** Collect the text content of a rendered tree, rendering function components. */
function textOf(node) {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(child => textOf(child)).join('')
  if (typeof node.type === 'function') return textOf(node.type({ ...node.props }))
  return textOf(node.props?.children)
}

/** Find every element matching a predicate in a tree. */
function find(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return found
  if (typeof node === 'string' || typeof node === 'number') return found
  if (Array.isArray(node)) { for (const child of node) find(child, predicate, found); return found }
  if (typeof node.type === 'function') { find(node.type({ ...node.props }), predicate, found); return found }
  if (predicate(node)) found.push(node)
  find(node.props?.children, predicate, found)
  return found
}

// 2. Loading phase.
formState.status = 'loading'
formState.value = undefined
notify()
assert.match(textOf(render()), /正在读取终端配置/)

// 3. Ready but empty: the empty state and the add menu render.
formState.status = 'ready'
formState.value = { profiles: [], defaultProfileId: '', includeDiscovered: true }
notify()
let tree = render()
assert.match(textOf(tree), /还没有配置终端/)
assert.match(textOf(tree), /预加载让「新建终端」几乎瞬间出现/)
const addSelect = find(tree, node => node.type === 'select' && node.props.className.includes('bt-add'))[0]
assert.ok(addSelect !== undefined, 'the add menu must render')
assert.equal(addSelect.props.value, '')

// 4. Adding a preset appends an editable profile with its command and args.
addSelect.props.onChange({ currentTarget: { value: 'git-bash' } })
tree = render()
assert.match(textOf(tree), /Git Bash/)
let commandInput = find(tree, node => node.type === 'input' && String(node.props.placeholder ?? '').includes('可执行文件'))[0]
assert.equal(commandInput.props.value, 'C:\\Program Files\\Git\\bin\\bash.exe')
const argsInput = find(tree, node => node.type === 'input' && String(node.props.placeholder ?? '').includes('-NoLogo'))[0]
assert.equal(argsInput.props.value, '-l -i')
const envInput = find(tree, node => node.type === 'textarea')[0]
assert.equal(envInput.props.value, '')
const preloadSelect = find(tree, node => node.type === 'select' && node.props['aria-label'] === '预加载')[0]
assert.ok(preloadSelect !== undefined, 'the preload strategy selector must render')
assert.equal(preloadSelect.props.value, 'none')
assert.deepEqual(preloadSelect.props.children.map(option => textOf(option)), ['不预加载', '按需待命', '始终待命'])
assert.match(textOf(tree), /按需待命.*始终待命/s)

// 5. Editing the environment block persists as KEY=VALUE pairs on save.
envInput.props.onChange({ currentTarget: { value: 'COLORTERM=truecolor\nLANG=zh_CN.UTF-8\n# comment\nbroken line' } })
find(render(), node => node.type === 'select' && node.props['aria-label'] === '预加载')[0]
  .props.onChange({ currentTarget: { value: 'always' } })
const saveButton = find(render(), node => node.type === 'button' && textOf(node) === '保存')[0]
assert.ok(saveButton !== undefined)
assert.equal(saveButton.props.disabled, false)
await face.save()
const saved = formState.value
assert.equal(saved.profiles.length, 1)
assert.deepEqual(saved.profiles[0].args, ['-l', '-i'])
assert.deepEqual(saved.profiles[0].env, { COLORTERM: 'truecolor', LANG: 'zh_CN.UTF-8' })
assert.equal(saved.profiles[0].command, 'C:\\Program Files\\Git\\bin\\bash.exe')
assert.equal(saved.profiles[0].preload, 'always')
assert.equal(saved.includeDiscovered, true)

// 6. The saved page reports success, and a later remount keeps the value.
assert.match(textOf(render()), /已保存/)
assert.match(textOf(render()), /Git Bash/)

// 7. An empty command blocks saving and explains why.
const nameInput = find(render(), node => node.type === 'input' && String(node.props.placeholder ?? '').includes('名称'))[0]
nameInput.props.onChange({ currentTarget: { value: 'Git Bash' } })
commandInput = find(render(), node => node.type === 'input' && String(node.props.placeholder ?? '').includes('可执行文件'))[0]
commandInput.props.onChange({ currentTarget: { value: '   ' } })
assert.equal(find(render(), node => node.type === 'button' && textOf(node) === '保存')[0].props.disabled, true)
assert.match(textOf(render()), /「启动命令」不能为空/)

// 8. Making a terminal the default records it on save.
commandInput.props.onChange({ currentTarget: { value: 'bash.exe' } })
const makeDefault = find(render(), node => node.type === 'button' && textOf(node) === '设为默认')[0]
assert.ok(makeDefault !== undefined)
makeDefault.props.onClick()
assert.match(textOf(render()), /默认/)
await face.save()
assert.equal(formState.value.defaultProfileId, formState.value.profiles[0].id)

// 9. Discard restores the saved value.
const before = JSON.stringify(formState.value)
commandInput = find(render(), node => node.type === 'input' && String(node.props.placeholder ?? '').includes('可执行文件'))[0]
commandInput.props.onChange({ currentTarget: { value: 'changed-again' } })
find(render(), node => node.type === 'select' && node.props['aria-label'] === '预加载')[0]
  .props.onChange({ currentTarget: { value: 'on-demand' } })
const discard = find(render(), node => node.type === 'button' && textOf(node) === '放弃更改')[0]
assert.equal(discard.props.disabled, false)
discard.props.onClick()
const reverted = find(render(), node => node.type === 'input' && String(node.props.placeholder ?? '').includes('可执行文件'))[0]
assert.equal(reverted.props.value, 'bash.exe', 'discard must restore the saved command')
assert.equal(find(render(), node => node.type === 'select' && node.props['aria-label'] === '预加载')[0].props.value, 'always',
  'discard must restore the saved preload strategy')
assert.equal(JSON.stringify(formState.value), before)

// 10. Removing the last profile returns to the empty state.
find(render(), node => node.type === 'button' && textOf(node) === '删除')[0].props.onClick()
assert.match(textOf(render()), /还没有配置终端/)

// 11. The unavailable phase explains itself and offers a retry.
formState.status = 'unavailable'
formState.value = undefined
notify()
tree = render()
assert.match(textOf(tree), /终端配置暂时不可用/)
assert.equal(find(tree, node => node.type === 'button' && textOf(node) === '重试').length, 1)

// 12. A configuration change from another window updates the page.
formState.status = 'ready'
formState.value = {
  profiles: [{ id: 'wsl', name: 'WSL', command: 'wsl.exe', args: [], env: {}, enabled: true }],
  defaultProfileId: 'wsl',
  includeDiscovered: false,
}
notify()
assert.match(textOf(render()), /WSL/)
assert.match(textOf(render()), /默认/)
assert.equal(find(render(), node => node.type === 'select' && node.props['aria-label'] === '预加载')[0].props.value, 'none',
  'an old stored profile without preload normalizes to none')

// 12b. A preload strategy from another window is shown and survives a save.
formState.value = {
  profiles: [{ id: 'wsl', name: 'WSL', command: 'wsl.exe', args: [], env: {}, enabled: true, preload: 'on-demand' }],
  defaultProfileId: 'wsl',
  includeDiscovered: false,
}
notify()
assert.equal(find(render(), node => node.type === 'select' && node.props['aria-label'] === '预加载')[0].props.value, 'on-demand')

// 13. The appearance card previews the palette and edits the terminal font.
tree = render()
const paletteSelect = find(tree, node => node.type === 'select' && node.props.id === 'bt-palette')[0]
assert.ok(paletteSelect !== undefined, 'the palette selector must render')
assert.equal(paletteSelect.props.value, 'campbell')
assert.equal(find(tree, node => node.type === 'span' && node.props.className === 'bt-swatch').length, 16)
const fontInput = find(tree, node => node.type === 'input' && node.props.id === 'bt-font')[0]
assert.equal(fontInput.props.value, '')
assert.equal(fontInput.props.disabled, false)

// 14. A palette change is saved with this plugin's configuration.
paletteSelect.props.onChange({ currentTarget: { value: 'dracula' } })
assert.match(textOf(render()), /有未保存的更改/)
await face.save()
assert.equal(formState.value.palette, 'dracula')
assert.equal(formState.value.profiles[0].preload, 'on-demand')

// 15. The terminal font is written to the application theme, which owns it.
find(render(), node => node.type === 'input' && node.props.id === 'bt-font')[0]
  .props.onChange({ currentTarget: { value: 'JetBrains Mono' } })
assert.match(textOf(render()), /有未保存的更改/)
await face.save()
assert.equal(themeState.value.terminalFontFamily, 'JetBrains Mono')
assert.equal(formState.value.palette, 'dracula')
assert.match(textOf(render()), /已保存/)

// 15b. Changing only the preload strategy is dirty and saves.
find(render(), node => node.type === 'select' && node.props['aria-label'] === '预加载')[0]
  .props.onChange({ currentTarget: { value: 'always' } })
assert.match(textOf(render()), /有未保存的更改/)
await face.save()
assert.equal(formState.value.profiles[0].preload, 'always')

// 15c. An unknown preload value degrades to none instead of leaking through.
formState.value = {
  profiles: [{ id: 'wsl', name: 'WSL', command: 'wsl.exe', args: [], env: {}, enabled: true, preload: 'sometimes' }],
  defaultProfileId: 'wsl',
  includeDiscovered: false,
}
notify()
assert.equal(find(render(), node => node.type === 'select' && node.props['aria-label'] === '预加载')[0].props.value, 'none')

// 16. The LLM terminal card renders the command input and the encoding options.
tree = render()
assert.match(textOf(tree), /LLM 终端/)
const llmCommandInput = find(tree, node => node.type === 'input' && node.props.id === 'bt-llm-command')[0]
assert.ok(llmCommandInput !== undefined, 'the LLM terminal location input must render')
assert.equal(llmCommandInput.props.value, '')
assert.match(String(llmCommandInput.props.placeholder), /pwsh\.exe/)
const llmEncodingSelect = find(tree, node => node.type === 'select' && node.props.id === 'bt-llm-encoding')[0]
assert.ok(llmEncodingSelect !== undefined, 'the LLM output encoding selector must render')
assert.equal(llmEncodingSelect.props.value, 'utf-8')
assert.deepEqual(
  find(llmEncodingSelect, node => node.type === 'option').map(option => option.props.value),
  ['utf-8', 'gbk', 'gb18030'],
)
assert.match(textOf(llmEncodingSelect), /UTF-8（推荐）/)
assert.match(textOf(llmEncodingSelect), /GBK（CP936）/)
assert.match(textOf(llmEncodingSelect), /GB18030/)
assert.match(textOf(tree), /下一条 LLM 命令生效/)

// 17. Editing the LLM terminal fields marks the page dirty and saves them with
//     this plugin's configuration, trimming the command like the Host does.
llmCommandInput.props.onChange({ currentTarget: { value: '  powershell.exe  ' } })
llmEncodingSelect.props.onChange({ currentTarget: { value: 'gbk' } })
assert.match(textOf(render()), /有未保存的更改/)
await face.save()
assert.equal(formState.value.llmTerminalCommand, 'powershell.exe')
assert.equal(formState.value.llmTerminalEncoding, 'gbk')
assert.ok(lastFormOps.some(op => op.op === 'set' && op.path[0] === 'llmTerminalCommand' && op.value === 'powershell.exe'))
assert.ok(lastFormOps.some(op => op.op === 'set' && op.path[0] === 'llmTerminalEncoding' && op.value === 'gbk'))
assert.match(textOf(render()), /已保存/)

// 18. Discard restores the saved LLM terminal values.
find(render(), node => node.type === 'select' && node.props.id === 'bt-llm-encoding')[0]
  .props.onChange({ currentTarget: { value: 'gb18030' } })
assert.match(textOf(render()), /有未保存的更改/)
find(render(), node => node.type === 'button' && textOf(node) === '放弃更改')[0].props.onClick()
tree = render()
assert.equal(find(tree, node => node.type === 'select' && node.props.id === 'bt-llm-encoding')[0].props.value, 'gbk')
assert.equal(find(tree, node => node.type === 'input' && node.props.id === 'bt-llm-command')[0].props.value, 'powershell.exe')

// 19. A configuration change from another window updates the LLM terminal
//     fields, and an unknown stored encoding falls back to UTF-8.
formState.value = { ...formState.value, llmTerminalCommand: 'pwsh.exe', llmTerminalEncoding: 'gb18030' }
notify()
tree = render()
assert.equal(find(tree, node => node.type === 'input' && node.props.id === 'bt-llm-command')[0].props.value, 'pwsh.exe')
assert.equal(find(tree, node => node.type === 'select' && node.props.id === 'bt-llm-encoding')[0].props.value, 'gb18030')
formState.value = { ...formState.value, llmTerminalEncoding: 'nope' }
notify()
assert.equal(find(render(), node => node.type === 'select' && node.props.id === 'bt-llm-encoding')[0].props.value, 'utf-8')

// 20. Every emitted element carries a tag or component plus an options object.
for (const element of elements) {
  assert.ok(typeof element.type === 'string' || typeof element.type === 'function')
  assert.ok(element.props !== null && typeof element.props === 'object')
}

console.log('ALL CLIENT PAGE ASSERTIONS PASSED')
