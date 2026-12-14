/**
 * Browser half of dsh-better-terminal.
 *
 * Registers one page in the Settings panel ("终端" / "Terminal") that edits the
 * terminal profiles the Host half launches and the separate LLM terminal the
 * AI agent's `pwsh` tool runs through. The page is a plain slot contribution:
 * it renders its own controls against the host theme tokens and persists
 * through the shared configuration forms service, so a save lands in the
 * profile's patch and takes effect on the next new terminal or LLM command.
 */

window.__ModuleLoader__.load({
  id: 'dsh-better-terminal',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace owned by this plugin. */
    const NS = 'better-terminal'
    /** Loader row id of the Host half; also the settings namespace of its Config. */
    const ENTRY_ID = 'better-terminal'
    /** Synthetic shell-path prefix shared with the Host half. */
    const PROFILE_PREFIX = 'bt:'
    /** Browser key the terminal feature remembers the last chosen shell under. */
    const SHELL_KEY = 'dsh.terminal.shell'

    /** Simplified Chinese dictionary; also the key set every other locale follows. */
    const zh = {
      nav: '终端',
      title: '终端',
      intro: '自定义「新建终端」可以启动的终端：启动命令、启动参数与环境变量，指定默认终端，为每个终端设置后台预加载，并调整终端的配色与字体；还可以单独配置 AI Agent 自己使用的 LLM 终端。没有配置任何终端时，菜单保持 DSH 自动发现的 shell。',
      loading: '正在读取终端配置…',
      unavailable: '终端配置暂时不可用。',
      unavailableHint: '通常是因为上层 patch 覆盖了插件配置，或该部署没有启用配置编辑。',
      retry: '重试',
      defaultTitle: '默认终端',
      defaultLabel: '新建终端时优先使用',
      defaultHint: '点击「新建终端」时直接使用它。在终端的 shell 菜单里另选一个，会改变下一次的选择。',
      defaultNone: '跟随 DSH 默认（自动发现的第一个 shell）',
      discoverTitle: '自动发现的 shell',
      discoverLabel: '在菜单中保留自动发现的 shell',
      discoverHint: '关闭后菜单只显示下面配置的终端。与某个终端启动同一可执行文件的自动项本来就会被隐藏。',
      listTitle: '终端列表',
      listHint: '这里的顺序就是新建终端菜单里的顺序。启动参数按空格拆分，含空格的参数用双引号包裹；环境变量每行一条 KEY=VALUE。',
      empty: '还没有配置终端。用右边的下拉框添加一个预设，或选择「自定义」。',
      addPlaceholder: '添加终端…',
      namePlaceholder: '名称，例如 Git Bash',
      commandLabel: '启动命令',
      commandPlaceholder: '可执行文件路径或 PATH 中的命令，例如 pwsh.exe',
      argsLabel: '启动参数',
      argsPlaceholder: '例如 -NoLogo（空格分隔；含空格用双引号）',
      envLabel: '环境变量',
      envPlaceholder: '例如 COLORTERM=truecolor',
      enabledLabel: '在菜单中显示',
      preloadLabel: '预加载',
      preloadNone: '不预加载',
      preloadOnDemand: '按需待命',
      preloadAlways: '始终待命',
      preloadIntro: '预加载让「新建终端」几乎瞬间出现：后台按这里的配置提前启动一个隐藏终端，点新建时直接接管同一个 PTY。预加载只在当前 Session 内生效，并占用该 Session 的终端名额。',
      preloadHint: '「按需待命」只在没有该类型终端时后台备好一个；「始终待命」始终在后台留一个，新建时直接接管并立刻再补一个。隐藏终端不出现在标签里，但占用会话终端名额；达到上限时不会额外预加载。',
      makeDefault: '设为默认',
      isDefault: '默认',
      remove: '删除',
      moveUp: '上移',
      moveDown: '下移',
      save: '保存',
      saving: '正在保存…',
      discard: '放弃更改',
      saved: '已保存，下一条新建终端或 LLM 命令生效。',
      saveFailed: '保存失败。',
      saveConflict: '配置已被其他窗口修改，已重新读取，请确认后再保存。',
      commandRequired: '「启动命令」不能为空。',
      unsaved: '有未保存的更改',
      done: '完成',
      presetPwsh7: 'PowerShell 7（pwsh.exe）',
      presetWindowsPowerShell: 'Windows PowerShell（powershell.exe）',
      presetCmd: '命令提示符（cmd.exe）',
      presetGitBash: 'Git Bash（常见安装路径）',
      presetWsl: 'WSL（wsl.exe）',
      presetNushell: 'Nushell（nu.exe）',
      presetCustom: '自定义…',
      gitBashWarning: '提示：这里填的是 git-bash.exe 时会另开一个窗口，无法作为终端使用；请改成 Git 安装目录下的 bin\\bash.exe。',
      configFromHost: '这些设置保存在 DSH profile 的配置里，同一 Host 上的窗口共享。',
      shellHint: '写入的环境变量会叠加在系统环境之上；COLORTERM=truecolor 默认已设置，可被下面的条目覆盖。',
      appearanceTitle: '终端外观',
      appearanceHint: '配色存在本插件的配置里，字体写进 DSH 的「外观」设置；两者都在点「保存」后生效，已经打开的终端也会跟着变。',
      paletteLabel: '配色方案',
      paletteHint: 'DSH 终端只从应用主题取前景色和背景色，16 个 ANSI 颜色用的是 xterm 内置的 Tango 调色板，所以同一个 prompt 在 Windows Terminal 里鲜艳、这里发暗。选定后插件会把颜色直接送进终端。',
      paletteCampbell: 'Campbell（Windows Terminal 默认）',
      paletteCampbellPowershell: 'Campbell Powershell（浅色）',
      paletteOneHalfDark: 'One Half Dark',
      paletteSolarizedDark: 'Solarized Dark',
      paletteDracula: 'Dracula',
      paletteNone: '不修改（跟随 xterm 内置调色板）',
      fontLabel: '终端字体',
      fontPlaceholder: '例如 JetBrains Mono；留空使用默认字体',
      fontHint: 'Powerline 箭头、分支图标显示成方块，是字体里缺这些字形。填成 Windows Terminal 里的同一个字体名即可一致；此设置写入「外观 → 终端字体」。',
      fontDetected: '本机检测到：',
      fontUse: '使用',
      fontUnavailable: '读不到「外观」设置，请到「外观 → 终端字体」里修改。',
      fontSaveFailed: '字体没有写入「外观」设置。',
      llmTitle: 'LLM 终端',
      llmHint: '以下设置只影响 AI Agent 通过 pwsh 工具执行命令时使用的终端环境，与右侧栏终端互不影响。保存后，下一条 LLM 命令生效。',
      llmCommandLabel: '终端位置',
      llmCommandPlaceholder: '可执行文件路径或 PATH 命令，例如 pwsh.exe / powershell.exe；留空自动',
      llmCommandHint: '请填写 PowerShell 可执行文件（pwsh.exe、powershell.exe 等）；DSH 仍按 -NoLogo -NoProfile -NonInteractive -Command 启动。留空沿用 DSH 的自动选择（通常解析到 Windows PowerShell 5.1）。',
      llmEncodingLabel: '输出编码',
      llmEncodingHint: 'UTF-8 保留 DSH 原生解码，并让 Python 等原生程序以 UTF-8 输出；GBK / GB18030 会改写 PowerShell 的输出编码并按字节解码，适合输出 GBK 的旧式工具。',
      llmEncodingUtf8: 'UTF-8（推荐）',
      llmEncodingGbk: 'GBK（CP936）',
      llmEncodingGb18030: 'GB18030',
      llmScopeNote: '此功能主要面向 Windows PowerShell；如果当前 shell 不是 PowerShell 方言，设置会被安全忽略。',
    }

    /** English dictionary; must carry every key of {@link zh}. */
    const en = {
      nav: 'Terminal',
      title: 'Terminal',
      intro: 'Choose what "New terminal" can launch — command, arguments and environment — which terminal is the default, whether each terminal preloads in the background, and how the terminal looks; you can also configure the separate LLM terminal the AI agent itself uses. With no profiles configured the menu keeps the shells DSH discovers.',
      loading: 'Reading terminal configuration…',
      unavailable: 'Terminal configuration is unavailable.',
      unavailableHint: 'Usually a higher patch layer overrides the plugin configuration, or this deployment cannot edit configuration.',
      retry: 'Retry',
      defaultTitle: 'Default terminal',
      defaultLabel: 'Preferred by "New terminal"',
      defaultHint: 'Used directly when you click New terminal. Picking another shell from the terminal’s shell menu changes the choice for the next terminal.',
      defaultNone: 'Follow DSH (the first discovered shell)',
      discoverTitle: 'Discovered shells',
      discoverLabel: 'Keep discovered shells in the menu',
      discoverHint: 'Turn off to list only the terminals configured below. A discovered entry that starts the same executable as a profile is hidden anyway.',
      listTitle: 'Terminals',
      listHint: 'This order is the order of the new-terminal menu. Arguments split on spaces, so quote one that contains a space; environment variables are one KEY=VALUE per line.',
      empty: 'No terminals configured yet. Add a preset from the menu on the right, or choose Custom.',
      addPlaceholder: 'Add a terminal…',
      namePlaceholder: 'Name, for example Git Bash',
      commandLabel: 'Command',
      commandPlaceholder: 'Executable path or a command on PATH, for example pwsh.exe',
      argsLabel: 'Arguments',
      argsPlaceholder: 'For example -NoLogo (space separated; quote arguments with spaces)',
      envLabel: 'Environment',
      envPlaceholder: 'For example COLORTERM=truecolor',
      enabledLabel: 'Show in the menu',
      preloadLabel: 'Preload',
      preloadNone: 'No preload',
      preloadOnDemand: 'On demand',
      preloadAlways: 'Always ready',
      preloadIntro: 'Preloading makes New terminal appear almost instantly: a hidden terminal is started ahead of time with the profile below and reused when you open one. Preloading is scoped to the Session that triggered it and counts against that Session’s terminal limit.',
      preloadHint: '“On demand” prepares one in the background only while no terminal of this type is open; “Always ready” keeps one standing by and refills it immediately after you open one. Hidden terminals never appear as tabs, but they count toward the Session’s terminal limit; no extra preload is started once the limit is reached.',
      makeDefault: 'Make default',
      isDefault: 'Default',
      remove: 'Remove',
      moveUp: 'Move up',
      moveDown: 'Move down',
      save: 'Save',
      saving: 'Saving…',
      discard: 'Discard',
      saved: 'Saved. The next terminal or LLM command uses it.',
      saveFailed: 'Saving failed.',
      saveConflict: 'Another window changed this configuration. It was reloaded; check it and save again.',
      commandRequired: 'The command must not be empty.',
      unsaved: 'Unsaved changes',
      done: 'Done',
      presetPwsh7: 'PowerShell 7 (pwsh.exe)',
      presetWindowsPowerShell: 'Windows PowerShell (powershell.exe)',
      presetCmd: 'Command Prompt (cmd.exe)',
      presetGitBash: 'Git Bash (usual install path)',
      presetWsl: 'WSL (wsl.exe)',
      presetNushell: 'Nushell (nu.exe)',
      presetCustom: 'Custom…',
      gitBashWarning: 'Note: git-bash.exe opens its own window and cannot serve as a terminal; use bin\\bash.exe inside the Git installation instead.',
      configFromHost: 'These settings live in the DSH profile configuration, so every window on this host shares them.',
      shellHint: 'Environment entries layer onto the system environment; COLORTERM=truecolor is set by default and can be overridden here.',
      appearanceTitle: 'Appearance',
      appearanceHint: 'The palette lives in this plugin’s configuration and the font is written to DSH’s Appearance settings; both apply on Save, including terminals that are already open.',
      paletteLabel: 'Color scheme',
      paletteHint: 'The terminal takes only its foreground and background from the application theme, so its sixteen ANSI colors fall back to xterm’s built-in Tango palette: the same prompt looks vivid in Windows Terminal and muted here. The chosen scheme is sent into the terminal itself.',
      paletteCampbell: 'Campbell (Windows Terminal default)',
      paletteCampbellPowershell: 'Campbell Powershell (light)',
      paletteOneHalfDark: 'One Half Dark',
      paletteSolarizedDark: 'Solarized Dark',
      paletteDracula: 'Dracula',
      paletteNone: 'Leave unchanged (xterm built-in palette)',
      fontLabel: 'Terminal font',
      fontPlaceholder: 'For example JetBrains Mono; leave empty for the default font',
      fontHint: 'Powerline arrows and branch icons show as boxes when the font lacks those glyphs. Use the same font name Windows Terminal uses; this writes Appearance → Terminal font.',
      fontDetected: 'Found on this machine:',
      fontUse: 'Use',
      fontUnavailable: 'The Appearance settings are unavailable; set the font in Appearance → Terminal font instead.',
      fontSaveFailed: 'The font was not written to the Appearance settings.',
      llmTitle: 'LLM terminal',
      llmHint: 'These settings affect only the terminal environment the AI agent uses for its pwsh tool; sidebar terminals are untouched. A save takes effect on the next LLM command.',
      llmCommandLabel: 'Terminal location',
      llmCommandPlaceholder: 'Executable path or a command on PATH, e.g. pwsh.exe / powershell.exe; leave empty for automatic',
      llmCommandHint: 'Enter a PowerShell executable (pwsh.exe, powershell.exe, …); DSH still launches it as -NoLogo -NoProfile -NonInteractive -Command. Leave empty to keep DSH’s automatic choice (usually Windows PowerShell 5.1).',
      llmEncodingLabel: 'Output encoding',
      llmEncodingHint: 'UTF-8 keeps DSH’s native decoding and makes Python and other native programs emit UTF-8; GBK / GB18030 rewrite PowerShell’s output encoding and decode the stream byte-by-byte, for older tools that print GBK.',
      llmEncodingUtf8: 'UTF-8 (recommended)',
      llmEncodingGbk: 'GBK (CP936)',
      llmEncodingGb18030: 'GB18030',
      llmScopeNote: 'This feature targets Windows PowerShell; if the mounted shell is not a PowerShell dialect the settings are safely ignored.',
    }

    /** Seeds offered by the add menu. Every value stays editable after adding. */
    const PRESETS = [
      { key: 'pwsh7', label: 'presetPwsh7', name: 'PowerShell 7', command: 'pwsh.exe', args: ['-NoLogo'] },
      { key: 'windows-powershell', label: 'presetWindowsPowerShell', name: 'Windows PowerShell', command: 'powershell.exe', args: ['-NoLogo'] },
      { key: 'cmd', label: 'presetCmd', name: 'cmd', command: 'cmd.exe', args: [] },
      { key: 'git-bash', label: 'presetGitBash', name: 'Git Bash', command: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['-l', '-i'] },
      { key: 'wsl', label: 'presetWsl', name: 'WSL', command: 'wsl.exe', args: [] },
      { key: 'nushell', label: 'presetNushell', name: 'Nushell', command: 'nu.exe', args: ['-l'] },
      { key: 'custom', label: 'presetCustom', name: '', command: '', args: [] },
    ]

    /** Preload strategies offered for each profile. */
    const PRELOAD_OPTIONS = [
      { id: 'none', label: 'preloadNone' },
      { id: 'on-demand', label: 'preloadOnDemand' },
      { id: 'always', label: 'preloadAlways' },
    ]

    /** Settings namespace of the Host theme plugin, which owns the terminal font. */
    const THEME_ENTRY_ID = 'ui-theme'

    /** Output encodings offered for the AI agent's own terminal, in settings order. */
    const LLM_ENCODING_OPTIONS = [
      { id: 'utf-8', label: 'llmEncodingUtf8' },
      { id: 'gbk', label: 'llmEncodingGbk' },
      { id: 'gb18030', label: 'llmEncodingGb18030' },
    ]

    /**
     * Normalize an output-encoding value, matching the Host's fallback.
     * @param value - candidate value.
     * @returns one of {@link LLM_ENCODING_OPTIONS}' ids.
     */
    function encodingId(value) {
      const id = typeof value === 'string' ? value.trim().toLowerCase() : ''
      return LLM_ENCODING_OPTIONS.some(option => option.id === id) ? id : 'utf-8'
    }

    /**
     * ANSI palettes the Host can paint into the screen, mirrored here so the
     * page can preview the sixteen colors before saving.
     */
    const PALETTE_OPTIONS = [
      {
        id: 'campbell',
        label: 'paletteCampbell',
        colors: ['#0C0C0C', '#C50F1F', '#13A10E', '#C19C00', '#0037DA', '#881798', '#3A96DD', '#CCCCCC',
          '#767676', '#E74856', '#16C60C', '#F9F1A5', '#3B78FF', '#B4009E', '#61D6D6', '#F2F2F2'],
      },
      {
        id: 'campbell-powershell',
        label: 'paletteCampbellPowershell',
        colors: ['#012456', '#C50F1F', '#13A10E', '#C19C00', '#0037DA', '#881798', '#3A96DD', '#CCCCCC',
          '#767676', '#E74856', '#16C60C', '#F9F1A5', '#3B78FF', '#B4009E', '#61D6D6', '#F2F2F2'],
      },
      {
        id: 'one-half-dark',
        label: 'paletteOneHalfDark',
        colors: ['#282C34', '#E06C75', '#98C379', '#E5C07B', '#61AFEF', '#C678DD', '#56B6C2', '#DCDFE4',
          '#5A6374', '#E06C75', '#98C379', '#E5C07B', '#61AFEF', '#C678DD', '#56B6C2', '#DCDFE4'],
      },
      {
        id: 'solarized-dark',
        label: 'paletteSolarizedDark',
        colors: ['#073642', '#DC322F', '#859900', '#B58900', '#268BD2', '#D33682', '#2AA198', '#EEE8D5',
          '#002B36', '#CB4B16', '#586E75', '#657B83', '#839496', '#6C71C4', '#93A1A1', '#FDF6E3'],
      },
      {
        id: 'dracula',
        label: 'paletteDracula',
        colors: ['#21222C', '#FF5555', '#50FA7B', '#F1FA8C', '#BD93F9', '#FF79C6', '#8BE9FD', '#F8F8F2',
          '#6272A4', '#FF6E6E', '#69FF94', '#FFFFA5', '#D6ACFF', '#FF92DF', '#A4FFFF', '#FFFFFF'],
      },
      { id: 'none', label: 'paletteNone', colors: null },
    ]

    /** Well-known monospace faces, so the page can offer what this machine has. */
    const FONT_CANDIDATES = [
      'JetBrains Mono', 'JetBrainsMono Nerd Font', 'Cascadia Code', 'Cascadia Mono', 'CaskaydiaCove Nerd Font',
      'Fira Code', 'FiraCode Nerd Font', 'MesloLGS NF', 'MesloLGS Nerd Font', 'Hack', 'Hack Nerd Font',
      'Source Code Pro', 'SauceCodePro Nerd Font', 'Iosevka', 'Iosevka Nerd Font', 'Victor Mono',
      'IBM Plex Mono', 'Roboto Mono', 'Space Mono', 'Ubuntu Mono', 'Noto Sans Mono', 'DejaVu Sans Mono',
      'Sarasa Mono SC', 'Sarasa Term SC', '更纱黑体 SC', 'Consolas', 'Courier New',
    ]

    /** Cached result of the installed-font probe; undefined until it runs once. */
    let detectedFonts

    /**
     * Probe which candidate faces this browser can actually render, by comparing
     * the advance width of a sample against each generic family alone.
     * @returns the installed candidates, in {@link FONT_CANDIDATES} order.
     */
    function detectFonts() {
      if (detectedFonts !== undefined) return detectedFonts
      detectedFonts = []
      try {
        const context = document.createElement('canvas').getContext('2d')
        if (context === null) return detectedFonts
        const sample = 'mmmmmmmmmmlli0O@'
        const bases = ['monospace', 'serif', 'sans-serif']
        const widths = new Map()
        for (const base of bases) {
          context.font = `40px ${base}`
          widths.set(base, context.measureText(sample).width)
        }
        for (const face of FONT_CANDIDATES) {
          const found = bases.some((base) => {
            context.font = `40px "${face}", ${base}`
            return context.measureText(sample).width !== widths.get(base)
          })
          if (found) detectedFonts.push(face)
        }
      } catch {
        // A browser without a measurable canvas simply offers no shortcuts.
      }
      return detectedFonts
    }

    /**
     * Split an argument line the way a shell would, honoring single and double quotes.
     * @param text - typed argument line.
     * @returns the argument vector.
     */
    function parseArguments(text) {
      const args = []
      let current = ''
      let quote = null
      let started = false
      for (const character of String(text)) {
        if (quote !== null) {
          if (character === quote) quote = null
          else current += character
          continue
        }
        if (character === '"' || character === "'") {
          quote = character
          started = true
          continue
        }
        if (/\s/u.test(character)) {
          if (started || current !== '') args.push(current)
          current = ''
          started = false
          continue
        }
        current += character
        started = true
      }
      if (started || current !== '') args.push(current)
      return args
    }

    /**
     * Render an argument vector back into an editable line.
     * @param args - argument vector.
     * @returns one space-separated line, quoting arguments that contain spaces.
     */
    function formatArguments(args) {
      return args.map(argument => (/\s/u.test(argument) ? `"${argument.replace(/"/gu, '')}"` : argument)).join(' ')
    }

    /**
     * Parse an environment editor block.
     * @param text - lines of `KEY=VALUE`.
     * @returns the environment map; malformed lines are ignored.
     */
    function parseEnvironment(text) {
      const env = {}
      for (const line of String(text).split('\n')) {
        const trimmed = line.trim()
        if (trimmed === '' || trimmed.startsWith('#')) continue
        const index = trimmed.indexOf('=')
        if (index <= 0) continue
        const key = trimmed.slice(0, index).trim()
        if (key === '') continue
        env[key] = trimmed.slice(index + 1)
      }
      return env
    }

    /**
     * Render an environment map into an editable block.
     * @param env - environment map.
     * @returns one `KEY=VALUE` per line.
     */
    function formatEnvironment(env) {
      return Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n')
    }

    /**
     * Normalize one stored preload strategy.
     * @param value - candidate value.
     * @returns a supported strategy, or `none` for missing/unknown values.
     */
    function normalizePreload(value) {
      return value === 'on-demand' || value === 'always' ? value : 'none'
    }

    /**
     * Read the stored form value into the persisted shape.
     * @param value - namespace snapshot value.
     * @returns profiles, default identity and the discovered-shell flag.
     */
    function normalizeValue(value) {
      const source = value !== null && typeof value === 'object' ? value : {}
      const profiles = Array.isArray(source.profiles) ? source.profiles : []
      return {
        profiles: profiles
          .filter(profile => profile !== null && typeof profile === 'object')
          .map(profile => ({
            id: typeof profile.id === 'string' ? profile.id : '',
            name: typeof profile.name === 'string' ? profile.name : '',
            command: typeof profile.command === 'string' ? profile.command : '',
            args: Array.isArray(profile.args) ? profile.args.map(argument => String(argument)) : [],
            env: profile.env !== null && typeof profile.env === 'object' && !Array.isArray(profile.env)
              ? Object.fromEntries(Object.entries(profile.env).map(([key, entry]) => [key, String(entry)]))
              : {},
            enabled: profile.enabled !== false,
            preload: normalizePreload(profile.preload),
          })),
        defaultProfileId: typeof source.defaultProfileId === 'string' ? source.defaultProfileId : '',
        includeDiscovered: source.includeDiscovered !== false,
        palette: typeof source.palette === 'string' && source.palette !== '' ? source.palette : 'campbell',
        llmTerminalCommand: typeof source.llmTerminalCommand === 'string' ? source.llmTerminalCommand.trim() : '',
        llmTerminalEncoding: encodingId(source.llmTerminalEncoding),
      }
    }

    /**
     * Project persisted values into the editor draft, which also carries the raw
     * argument and environment text so typing never fights the parser.
     * @param saved - persisted values.
     * @param font - terminal font currently stored in the application theme.
     * @returns an editable draft.
     */
    function draftOf(saved, font = '') {
      return {
        profiles: saved.profiles.map(profile => ({
          ...profile,
          args: [...profile.args],
          env: { ...profile.env },
          argsText: formatArguments(profile.args),
          envText: formatEnvironment(profile.env),
        })),
        defaultProfileId: saved.defaultProfileId,
        includeDiscovered: saved.includeDiscovered,
        palette: saved.palette,
        llmTerminalCommand: saved.llmTerminalCommand,
        llmTerminalEncoding: saved.llmTerminalEncoding,
        font,
      }
    }

    /**
     * Project the editor draft back into persisted values.
     * @param draft - editable draft.
     * @returns values ready for the configuration form.
     */
    function savedOf(draft) {
      return {
        profiles: draft.profiles.map(profile => ({
          id: profile.id,
          name: String(profile.name ?? '').trim(),
          command: String(profile.command ?? '').trim(),
          args: parseArguments(profile.argsText),
          env: parseEnvironment(profile.envText),
          enabled: profile.enabled !== false,
          preload: normalizePreload(profile.preload),
        })),
        defaultProfileId: draft.defaultProfileId,
        includeDiscovered: draft.includeDiscovered,
        palette: draft.palette,
        llmTerminalCommand: String(draft.llmTerminalCommand ?? '').trim(),
        llmTerminalEncoding: encodingId(draft.llmTerminalEncoding),
      }
    }

    /**
     * Compare two persisted value sets by content.
     * @param left - first value set.
     * @param right - second value set.
     * @returns whether they are equivalent.
     */
    function sameValue(left, right) {
      return JSON.stringify(left) === JSON.stringify(right)
    }

    /**
     * Mint a stable identity for a new profile.
     * @returns an identity matching the Host's accepted character set.
     */
    function newProfileId() {
      return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    }

    /** Component-local stylesheet, so the page needs no asset pipeline. */
    const CSS = `
.bt-section { display: flex; flex-direction: column; gap: 12px; max-width: 760px; color: var(--dsw-alias-label-primary); }
.bt-heading { margin: 0; font-size: 18px; font-weight: 600; }
.bt-intro { margin: 0; font-size: 13px; line-height: 1.6; color: var(--dsw-alias-label-tertiary); }
.bt-body { display: flex; flex-direction: column; gap: 12px; }
.bt-card { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-bg-layer-1); }
.bt-cardHead { display: flex; flex-direction: column; gap: 4px; }
.bt-cardTitle { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.bt-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.bt-label { font-size: 13px; font-weight: 500; }
.bt-hint { margin: 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-tertiary); }
.bt-select { box-sizing: border-box; height: 32px; max-width: 340px; padding: 0 8px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }
.bt-select:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.bt-add { max-width: 240px; }
.bt-check { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.bt-check input { width: 14px; height: 14px; accent-color: var(--dsw-alias-state-business-primary); }
.bt-listHead { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 4px; }
.bt-profile { gap: 12px; }
.bt-profile-off { opacity: 0.62; }
.bt-profileHead { display: flex; align-items: center; gap: 8px; }
.bt-profileIndex { min-width: 18px; font-size: 12px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.bt-name { flex: 1; min-width: 120px; }
.bt-field { display: flex; flex-direction: column; gap: 4px; }
.bt-fieldLabel { font-size: 12px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.bt-input { box-sizing: border-box; width: 100%; height: 32px; padding: 0 10px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; }
.bt-input:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); }
.bt-input.bt-invalid { border-color: var(--dsw-alias-state-error-primary); }
.bt-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
.bt-textarea { height: auto; min-height: 50px; padding: 6px 10px; line-height: 1.5; resize: vertical; }
.bt-invalidText { font-size: 12px; color: var(--dsw-alias-state-error-primary); }
.bt-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding-top: 4px; }
.bt-button { display: inline-flex; align-items: center; justify-content: center; gap: 4px; height: 32px; padding: 0 14px; border: none; border-radius: var(--dsw-radius-md); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; cursor: pointer; }
.bt-button:disabled { cursor: default; opacity: 0.4; }
.bt-primary { background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.bt-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.bt-ghost:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.bt-ghost:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.bt-outline { box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l4); }
.bt-small { height: 26px; padding: 0 8px; font-size: 12px; }
.bt-icon { width: 26px; height: 26px; padding: 0; font-size: 13px; }
.bt-danger { color: var(--dsw-alias-state-error-primary); }
.bt-badge { display: inline-flex; align-items: center; padding: 1px 8px; border-radius: 999px; background: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-label-primary-foreground); font-size: 11px; line-height: 17px; font-weight: 500; }
.bt-status { margin: 0; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.bt-swatches { display: flex; gap: 3px; flex-wrap: wrap; }
.bt-swatch { width: 18px; height: 12px; border-radius: 2px; box-shadow: inset 0 0 0 0.5px rgba(127, 127, 127, 0.35); }
.bt-chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.bt-chip { padding: 2px 8px; border: 0.5px solid var(--dsw-alias-border-l4); border-radius: 999px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; }
.bt-chip:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.bt-status-ok { color: var(--dsw-alias-state-success-primary); }
.bt-status-error { color: var(--dsw-alias-state-error-primary); }
.bt-footNote { margin: 0; font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-dimmed); }
`

    /**
     * Render one named style element, so a remount replaces it instead of stacking copies.
     * @returns the style element.
     */
    function Styles() {
      return h('style', null, CSS)
    }

    /**
     * Navigation glyph of the section, drawn in the current text color.
     * @param props - requested square edge in pixels.
     * @returns the icon element.
     */
    function SectionIcon(props) {
      const edge = typeof props?.size === 'number' && props.size > 0 ? props.size : 16
      return h('svg', {
        width: edge, height: edge, viewBox: '0 0 36 36', fill: 'none',
        'aria-hidden': 'true', focusable: 'false',
      },
      h('rect', { x: 5.5, y: 7.5, width: 25, height: 21, rx: 3.5, stroke: 'currentColor', strokeWidth: 1.7, opacity: 0.85 }),
      h('path', { d: 'M5.5 13.2H30.5', stroke: 'currentColor', strokeWidth: 1.3, opacity: 0.45 }),
      h('path', { d: 'M10.6 17.4 14 20.6l-3.4 3.2', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      h('rect', { x: 17, y: 20.1, width: 7.8, height: 2.7, rx: 1.35, fill: 'currentColor' }))
    }

    /** State shown before the plugin instance publishes its store. */
    const INITIAL_STATE = {
      phase: 'loading',
      saved: { profiles: [], defaultProfileId: '', includeDiscovered: true, palette: 'campbell', llmTerminalCommand: '', llmTerminalEncoding: 'utf-8' },
      draft: { profiles: [], defaultProfileId: '', includeDiscovered: true, palette: 'campbell', llmTerminalCommand: '', llmTerminalEncoding: 'utf-8', font: '' },
      notice: undefined,
      error: undefined,
      saving: false,
      /** Terminal font currently stored in the application theme. */
      themeFont: '',
      /** Whether the theme namespace is served and writable. */
      themeReady: false,
    }

    /**
     * Observable the section subscribes to. The plugin instance replaces the
     * two functions with its own store while it is loaded, which keeps the page
     * renderable even if it outlives the instance for one frame.
     */
    const pageState = {
      subscribe: () => () => {},
      getSnapshot: () => INITIAL_STATE,
    }

    /**
     * The "Terminal" settings page. The page state lives in the module-level
     * store that `apply` installs, so switching sections (which unmounts the
     * page) keeps unsaved drafts.
     * @param props - slot runtime props, the bound locale and the injected face.
     * @returns the section element tree.
     */
    function TerminalSettingsSection(props) {
      const { t, close, save, discard, mutateDraft, reload } = props
      const state = React.useSyncExternalStore(pageState.subscribe, pageState.getSnapshot)
      const draft = state.draft
      const dirty = !sameValue(savedOf(draft), state.saved) || String(draft.font ?? '') !== state.themeFont
      const valid = draft.profiles.every(profile => String(profile.command ?? '').trim() !== '')
      const defaultId = draft.profiles.some(profile => profile.id === draft.defaultProfileId && profile.enabled)
        ? draft.defaultProfileId
        : ''
      const gitBashWarning = draft.profiles.some(profile => /git-bash\.exe$/iu.test(String(profile.command ?? '').trim()))

      const patchProfile = (index, patch) => {
        mutateDraft(current => ({
          ...current,
          profiles: current.profiles.map((profile, position) => (position === index ? { ...profile, ...patch } : profile)),
        }))
      }

      const removeProfile = (index) => {
        mutateDraft((current) => {
          const removed = current.profiles[index]
          const profiles = current.profiles.filter((_, position) => position !== index)
          return {
            ...current,
            profiles,
            defaultProfileId: removed !== undefined && current.defaultProfileId === removed.id
              ? (profiles.find(profile => profile.enabled)?.id ?? '')
              : current.defaultProfileId,
          }
        })
      }

      const moveProfile = (index, offset) => {
        mutateDraft((current) => {
          const target = index + offset
          if (target < 0 || target >= current.profiles.length) return current
          const profiles = [...current.profiles]
          const [moved] = profiles.splice(index, 1)
          profiles.splice(target, 0, moved)
          return { ...current, profiles }
        })
      }

      const addPreset = (key) => {
        const preset = PRESETS.find(candidate => candidate.key === key)
        if (preset === undefined) return
        mutateDraft(current => ({
          ...current,
          profiles: [...current.profiles, {
            id: newProfileId(),
            name: preset.name,
            command: preset.command,
            args: [...preset.args],
            env: {},
            enabled: true,
            preload: 'none',
            argsText: formatArguments(preset.args),
            envText: '',
          }],
        }))
      }

      const card = children => h('div', { className: 'bt-card' }, ...children)
      const groupTitle = (title, hint) => h('div', { className: 'bt-cardHead' },
        h('span', { className: 'bt-cardTitle' }, title),
        hint !== undefined && h('p', { className: 'bt-hint' }, hint))

      const statusLine = () => {
        if (state.error !== undefined) return h('p', { className: 'bt-status bt-status-error', role: 'alert' }, state.error)
        if (state.notice !== undefined) return h('p', { className: 'bt-status bt-status-ok', role: 'status' }, state.notice)
        if (dirty) return h('p', { className: 'bt-status', role: 'status' }, t('unsaved'))
        return null
      }

      const palette = PALETTE_OPTIONS.find(option => option.id === draft.palette) ?? PALETTE_OPTIONS[0]
      const fontChoices = detectFonts().filter(face => face !== String(draft.font ?? '').trim())

      const appearanceCard = () => card([
        groupTitle(t('appearanceTitle'), t('appearanceHint')),
        h('div', { className: 'bt-row' },
          h('label', { className: 'bt-label', htmlFor: 'bt-palette' }, t('paletteLabel')),
          h('select', {
            id: 'bt-palette',
            className: 'bt-select',
            value: draft.palette,
            onChange: (event) => { mutateDraft(current => ({ ...current, palette: event.currentTarget.value })) },
          },
          PALETTE_OPTIONS.map(option => h('option', { key: option.id, value: option.id }, t(option.label))))),
        palette.colors !== null && h('div', { className: 'bt-swatches', 'aria-hidden': 'true' },
          ...palette.colors.map((color, index) => h('span', { key: index, className: 'bt-swatch', style: { background: color } }))),
        h('p', { className: 'bt-hint' }, t('paletteHint')),
        h('div', { className: 'bt-field' },
          h('label', { className: 'bt-fieldLabel', htmlFor: 'bt-font' }, t('fontLabel')),
          h('input', {
            id: 'bt-font',
            className: 'bt-input bt-mono',
            value: draft.font,
            placeholder: t('fontPlaceholder'),
            disabled: !state.themeReady,
            'aria-describedby': 'bt-font-hint',
            onChange: (event) => { mutateDraft(current => ({ ...current, font: event.currentTarget.value })) },
          }),
          state.themeReady
            ? h('p', { className: 'bt-hint', id: 'bt-font-hint' }, t('fontHint'))
            : h('p', { className: 'bt-invalidText', id: 'bt-font-hint' }, t('fontUnavailable')),
          state.themeReady && fontChoices.length > 0 && h('div', { className: 'bt-chips' },
            h('span', { className: 'bt-hint' }, t('fontDetected')),
            ...fontChoices.slice(0, 10).map(face => h('button', {
              key: face,
              type: 'button',
              className: 'bt-chip',
              onClick: () => { mutateDraft(current => ({ ...current, font: face })) },
            }, face)))),
      ])

      const llmTerminalCard = () => card([
        groupTitle(t('llmTitle'), t('llmHint')),
        h('div', { className: 'bt-field' },
          h('label', { className: 'bt-fieldLabel', htmlFor: 'bt-llm-command' }, t('llmCommandLabel')),
          h('input', {
            id: 'bt-llm-command',
            className: 'bt-input bt-mono',
            value: draft.llmTerminalCommand,
            placeholder: t('llmCommandPlaceholder'),
            'aria-describedby': 'bt-llm-command-hint',
            onChange: (event) => { mutateDraft(current => ({ ...current, llmTerminalCommand: event.currentTarget.value })) },
          }),
          h('p', { className: 'bt-hint', id: 'bt-llm-command-hint' }, t('llmCommandHint'))),
        h('div', { className: 'bt-row' },
          h('label', { className: 'bt-label', htmlFor: 'bt-llm-encoding' }, t('llmEncodingLabel')),
          h('select', {
            id: 'bt-llm-encoding',
            className: 'bt-select',
            value: draft.llmTerminalEncoding,
            onChange: (event) => { mutateDraft(current => ({ ...current, llmTerminalEncoding: encodingId(event.currentTarget.value) })) },
          },
          LLM_ENCODING_OPTIONS.map(option => h('option', { key: option.id, value: option.id }, t(option.label))))),
        h('p', { className: 'bt-hint' }, t('llmEncodingHint')),
        h('p', { className: 'bt-footNote' }, t('llmScopeNote')),
      ])

      const profileCard = (profile, index) => h('div', {
        key: profile.id,
        className: `bt-card bt-profile${profile.enabled ? '' : ' bt-profile-off'}`,
      },
      h('div', { className: 'bt-profileHead' },
        h('span', { className: 'bt-profileIndex' }, String(index + 1)),
        h('input', {
          className: 'bt-input bt-name',
          value: profile.name,
          placeholder: t('namePlaceholder'),
          'aria-label': t('namePlaceholder'),
          onChange: (event) => { patchProfile(index, { name: event.currentTarget.value }) },
        }),
        draft.defaultProfileId === profile.id
          ? h('span', { className: 'bt-badge' }, t('isDefault'))
          : h('button', {
            type: 'button',
            className: 'bt-button bt-ghost bt-small',
            onClick: () => { mutateDraft(current => ({ ...current, defaultProfileId: profile.id })) },
          }, t('makeDefault')),
        h('button', {
          type: 'button', className: 'bt-button bt-ghost bt-icon', 'aria-label': t('moveUp'),
          disabled: index === 0, onClick: () => { moveProfile(index, -1) },
        }, '↑'),
        h('button', {
          type: 'button', className: 'bt-button bt-ghost bt-icon', 'aria-label': t('moveDown'),
          disabled: index === draft.profiles.length - 1, onClick: () => { moveProfile(index, 1) },
        }, '↓'),
        h('button', {
          type: 'button', className: 'bt-button bt-ghost bt-danger bt-small',
          onClick: () => { removeProfile(index) },
        }, t('remove'))),
      h('label', { className: 'bt-field' },
        h('span', { className: 'bt-fieldLabel' }, t('commandLabel')),
        h('input', {
          className: `bt-input bt-mono${String(profile.command ?? '').trim() === '' ? ' bt-invalid' : ''}`,
          value: profile.command,
          placeholder: t('commandPlaceholder'),
          'aria-invalid': String(profile.command ?? '').trim() === '',
          onChange: (event) => { patchProfile(index, { command: event.currentTarget.value }) },
        }),
        String(profile.command ?? '').trim() === '' && h('span', { className: 'bt-invalidText' }, t('commandRequired'))),
      h('label', { className: 'bt-field' },
        h('span', { className: 'bt-fieldLabel' }, t('argsLabel')),
        h('input', {
          className: 'bt-input bt-mono',
          value: profile.argsText,
          placeholder: t('argsPlaceholder'),
          onChange: (event) => { patchProfile(index, { argsText: event.currentTarget.value }) },
        })),
      h('label', { className: 'bt-field' },
        h('span', { className: 'bt-fieldLabel' }, t('envLabel')),
        h('textarea', {
          className: 'bt-input bt-mono bt-textarea',
          rows: 2,
          value: profile.envText,
          placeholder: t('envPlaceholder'),
          onChange: (event) => { patchProfile(index, { envText: event.currentTarget.value }) },
        })),
      h('label', { className: 'bt-field' },
        h('span', { className: 'bt-fieldLabel' }, t('preloadLabel')),
        h('select', {
          className: 'bt-select',
          value: normalizePreload(profile.preload),
          'aria-label': t('preloadLabel'),
          onChange: (event) => { patchProfile(index, { preload: normalizePreload(event.currentTarget.value) }) },
        },
        PRELOAD_OPTIONS.map(option => h('option', { key: option.id, value: option.id }, t(option.label)))),
        h('p', { className: 'bt-hint' }, t('preloadHint'))),
      h('label', { className: 'bt-check' },
        h('input', {
          type: 'checkbox',
          checked: profile.enabled,
          onChange: (event) => { patchProfile(index, { enabled: event.currentTarget.checked }) },
        }),
        h('span', {}, t('enabledLabel'))))

      const content = () => {
        if (state.phase === 'loading') return h('p', { className: 'bt-hint' }, t('loading'))
        if (state.phase === 'unavailable') {
          return card([
            h('p', { className: 'bt-status bt-status-error' }, t('unavailable')),
            h('p', { className: 'bt-hint' }, t('unavailableHint')),
            h('div', { className: 'bt-actions' },
              h('button', { type: 'button', className: 'bt-button bt-outline', onClick: () => { reload() } }, t('retry')),
              h('button', { type: 'button', className: 'bt-button bt-ghost', onClick: () => { close() } }, t('done'))),
          ])
        }
        return h('div', { className: 'bt-body' },
          card([
            groupTitle(t('defaultTitle'), t('defaultHint')),
            h('div', { className: 'bt-row' },
              h('label', { className: 'bt-label', htmlFor: 'bt-default' }, t('defaultLabel')),
              h('select', {
                id: 'bt-default',
                className: 'bt-select',
                value: defaultId,
                onChange: (event) => { mutateDraft(current => ({ ...current, defaultProfileId: event.currentTarget.value })) },
              },
              h('option', { value: '' }, t('defaultNone')),
              draft.profiles.filter(profile => profile.enabled).map(profile => h('option', { key: profile.id, value: profile.id },
                String(profile.name ?? '').trim() || String(profile.command ?? '').trim() || profile.id)))),
          ]),
          card([
            groupTitle(t('discoverTitle')),
            h('label', { className: 'bt-check' },
              h('input', {
                type: 'checkbox',
                checked: draft.includeDiscovered,
                onChange: (event) => { mutateDraft(current => ({ ...current, includeDiscovered: event.currentTarget.checked })) },
              }),
              h('span', {}, t('discoverLabel'))),
            h('p', { className: 'bt-hint' }, t('discoverHint')),
          ]),
          h('div', { className: 'bt-listHead' },
            h('span', { className: 'bt-cardTitle' }, t('listTitle')),
            h('select', {
              className: 'bt-select bt-add',
              value: '',
              'aria-label': t('addPlaceholder'),
              onChange: (event) => { const key = event.currentTarget.value; addPreset(key) },
            },
            h('option', { value: '' }, t('addPlaceholder')),
            PRESETS.map(preset => h('option', { key: preset.key, value: preset.key }, t(preset.label))))),
          h('p', { className: 'bt-hint' }, t('listHint')),
          h('p', { className: 'bt-hint' }, t('preloadIntro')),
          draft.profiles.length === 0
            ? card([h('p', { className: 'bt-hint' }, t('empty'))])
            : h('div', { className: 'bt-body' }, ...draft.profiles.map(profileCard)),
          gitBashWarning && h('p', { className: 'bt-status bt-status-error' }, t('gitBashWarning')),
          h('p', { className: 'bt-hint' }, t('shellHint')),
          appearanceCard(),
          llmTerminalCard(),
          h('div', { className: 'bt-actions' },
            h('button', {
              type: 'button', className: 'bt-button bt-primary', disabled: state.saving || !dirty || !valid,
              onClick: () => { void save() },
            }, state.saving ? t('saving') : t('save')),
            h('button', {
              type: 'button', className: 'bt-button bt-ghost', disabled: state.saving || !dirty,
              onClick: () => { discard() },
            }, t('discard')),
            h('button', {
              type: 'button', className: 'bt-button bt-ghost', style: { marginLeft: 'auto' },
              onClick: () => { close() },
            }, t('done'))),
          statusLine(),
          h('p', { className: 'bt-footNote' }, t('configFromHost')))
      }

      return h('section', { className: 'bt-section' },
        h(Styles, null),
        h('h2', { className: 'bt-heading' }, t('title')),
        h('p', { className: 'bt-intro' }, t('intro')),
        content())
    }

    /**
     * Register the settings page and its dictionary.
     * @param ctx - Client root context.
     */
    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'better-terminal: dictionaries')

      /** Minimal observable store: the snapshot keeps its reference until a change. */
      let state = INITIAL_STATE
      const listeners = new Set()
      const store = {
        getSnapshot: () => state,
        subscribe: (listener) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      }
      pageState.subscribe = store.subscribe
      pageState.getSnapshot = store.getSnapshot
      const setState = (patch) => {
        state = { ...state, ...patch }
        for (const listener of [...listeners]) listener()
      }

      const form = ctx.configForms.get(ENTRY_ID)
      // The application theme owns the terminal font; this page edits that one
      // field instead of keeping a second copy the screen would never read.
      const themeForm = ctx.configForms.get(THEME_ENTRY_ID)

      /** Fold the theme namespace, which owns the terminal font, into the page state. */
      const syncFromTheme = () => {
        const snapshot = themeForm.getSnapshot()
        const ready = snapshot.status === 'ready' && snapshot.value !== null && typeof snapshot.value === 'object'
        const font = ready && typeof snapshot.value.terminalFontFamily === 'string' ? snapshot.value.terminalFontFamily : ''
        if (state.themeReady === ready && state.themeFont === font) return
        const untouched = String(state.draft.font ?? '') === state.themeFont
        setState({
          themeReady: ready,
          themeFont: font,
          draft: untouched ? { ...state.draft, font } : state.draft,
        })
      }

      ctx.effect(() => themeForm.subscribe(syncFromTheme), 'better-terminal: theme subscription')
      syncFromTheme()

      /** Fold the configuration form snapshot into the page state. */
      const syncFromForm = () => {
        const snapshot = form.getSnapshot()
        if (snapshot.status === 'loading') {
          if (state.phase !== 'loading') setState({ phase: 'loading' })
          return
        }
        if (snapshot.status === 'unavailable' || snapshot.value === undefined) {
          if (state.phase !== 'unavailable') setState({ phase: 'unavailable' })
          return
        }
        const saved = normalizeValue(snapshot.value)
        const savedChanged = !sameValue(saved, state.saved)
        const edited = state.phase === 'ready' && !sameValue(savedOf(state.draft), state.saved)
        const patch = {
          phase: 'ready',
          saved,
          draft: savedChanged && !edited ? draftOf(saved, state.themeFont) : state.draft,
        }
        if (savedChanged) {
          patch.notice = undefined
          patch.error = undefined
        }
        const draftChanged = patch.draft !== state.draft
        if (state.phase !== 'ready' || savedChanged || draftChanged) setState(patch)
      }

      ctx.effect(() => form.subscribe(syncFromForm), 'better-terminal: form subscription')
      syncFromForm()

      const mutateDraft = (mutator) => {
        setState({ draft: mutator(state.draft), notice: undefined, error: undefined })
      }

      /**
       * Remember the saved default in this browser, so the plain "New terminal"
       * action opens it instead of the previously chosen shell.
       * @param defaultProfileId - identity of the default profile.
       */
      const rememberDefault = (defaultProfileId) => {
        try {
          const terminals = ctx.get('webTerminals')
          const remember = typeof terminals?.selectShell === 'function'
            ? path => { terminals.selectShell(path) }
            : path => { globalThis.localStorage?.setItem(SHELL_KEY, path) }
          if (defaultProfileId !== '') {
            remember(`${PROFILE_PREFIX}${defaultProfileId}`)
            return
          }
          if (typeof terminals?.selectShell === 'function') return
          if ((globalThis.localStorage?.getItem(SHELL_KEY) ?? '').startsWith(PROFILE_PREFIX)) globalThis.localStorage?.removeItem(SHELL_KEY)
        } catch (error) {
          ctx.logger?.warn?.('better-terminal: remembering the default terminal failed', error)
        }
      }

      const save = async () => {
        const value = savedOf(state.draft)
        if (value.profiles.some(profile => profile.command === '')) {
          setState({ error: t('commandRequired'), notice: undefined })
          return
        }
        const enabled = value.profiles.filter(profile => profile.enabled).map(profile => profile.id)
        const defaultProfileId = enabled.includes(value.defaultProfileId) ? value.defaultProfileId : ''
        const font = String(state.draft.font ?? '').trim()
        const fontChanged = state.themeReady && font !== state.themeFont
        setState({ saving: true, notice: undefined, error: undefined })
        let accepted
        try {
          accepted = await form.mutate([
            { op: 'set', path: ['profiles'], value: value.profiles },
            { op: 'set', path: ['defaultProfileId'], value: defaultProfileId },
            { op: 'set', path: ['includeDiscovered'], value: value.includeDiscovered },
            { op: 'set', path: ['palette'], value: value.palette },
            { op: 'set', path: ['llmTerminalCommand'], value: value.llmTerminalCommand },
            { op: 'set', path: ['llmTerminalEncoding'], value: value.llmTerminalEncoding },
          ], form.getSnapshot().revision)
        } catch (error) {
          setState({ saving: false, error: `${t('saveFailed')} ${error instanceof Error ? error.message : String(error)}` })
          return
        }
        if (accepted !== true) {
          setState({ saving: false, error: t('saveConflict') })
          return
        }
        if (fontChanged) {
          let stored
          try {
            stored = await themeForm.mutate([
              { op: 'set', path: ['terminalFontFamily'], value: font },
            ], themeForm.getSnapshot().revision)
          } catch (error) {
            setState({ saving: false, notice: t('saved'), error: `${t('fontSaveFailed')} ${error instanceof Error ? error.message : String(error)}` })
            rememberDefault(defaultProfileId)
            return
          }
          if (stored !== true) {
            setState({ saving: false, notice: t('saved'), error: t('fontSaveFailed') })
            rememberDefault(defaultProfileId)
            return
          }
          setState({ saving: false, notice: t('saved'), error: undefined, draft: { ...state.draft, font } })
          rememberDefault(defaultProfileId)
          return
        }
        setState({ saving: false, notice: t('saved') })
        rememberDefault(defaultProfileId)
      }

      const discard = () => {
        setState({ draft: draftOf(state.saved, state.themeFont), notice: undefined, error: undefined })
      }

      const reload = () => {
        setState({ phase: 'loading', notice: undefined, error: undefined })
        void ctx.configForms.describe().ensure()
      }

      ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: ENTRY_ID,
        order: 55,
        label: () => t('nav'),
      }, SectionIcon)), 'better-terminal: settings icon')

      ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: ENTRY_ID,
        order: 55,
        label: () => t('nav'),
        locale: NS,
        inject: () => ({
          save,
          discard,
          mutateDraft,
          reload,
        }),
      }, TerminalSettingsSection)), 'better-terminal: settings page')
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply,
    }
  },
})
