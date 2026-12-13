# dsh-better-terminal

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

一个 **DSH（DeepSeek Harness）插件**，给右侧栏终端补上它缺的那部分配置：**多个终端、默认终端，以及终端实际渲染出来的配色与字体**。

DSH 自带的终端只会打开执行环境自己报告的那个 shell：启动参数由可执行文件名推导出来，没法加环境变量，也没法改观感。这个插件保留那套行为，把缺的补上。装好后，所有配置都在 **设置 → 终端**。

## 功能

- **多终端配置**：每个终端有自己的名称、启动命令（绝对路径或 `PATH` 里的命令）、启动参数、环境变量，以及「在菜单中显示」开关。
- **菜单顺序可控**：配置的终端排在自动发现的 shell 之前，默认终端排第一；与某个终端启动同一可执行文件的自动项会被隐藏，避免重复。
- **默认终端**：点「新建终端」直接用它；在 shell 菜单里另选一个，会改变下一次的选择（沿用 DSH 自己的记忆行为）。
- **真实终端**：每个配置项都开一个真正的 PTY 标签，`TERM=xterm-256color`，并默认注入 `COLORTERM=truecolor`（可被覆盖），所以全屏 TUI、256 色和 24 位色都正常。
- **终端外观**：6 种 ANSI 配色方案（Campbell、Campbell Powershell、One Half Dark、Solarized Dark、Dracula、不修改），以及终端字体。
- **零配置即原生**：不配置任何终端时，菜单和外观与 DSH 原生完全一致。

## 安装

本插件是一个 DSH **bundle**，代码是纯 JS、无需构建；装进某个 profile 即可使用。

**要求**：带侧栏终端的 DSH（`@deepseek-ai/dsh-api-terminal-controller`）。本插件针对 `@deepseek-ai/dsh-*` **0.2.2-rc.5** 与 **0.3.0-rc.1** 的内部结构开发和测试。

### 方式一：从 GitHub 安装（推荐）

在 DSH 的插件管理里添加安装规格：

```
github:cyrxdzj/dsh-better-terminal
```

等价写法：`https://github.com/cyrxdzj/dsh-better-terminal`。需要锁定版本时用 tag 或提交：

```
github:cyrxdzj/dsh-better-terminal#v0.2.0
```

### 方式二：本地目录（开发用）

```
link:D:/dengzijun/gitee/dsh-better-terminal
```

改完 `index.js` 后重启 DSH 即可看到效果，改 `client.js` 只需刷新页面。

### 方式三：手动改 profile

在 profile 目录（例如 `~/.dsh/profiles/desktop`）的 `package.json` 里加依赖和 bundle 条目：

```json
{
  "dependencies": {
    "dsh-better-terminal": "github:cyrxdzj/dsh-better-terminal"
  },
  "dsh": {
    "profile": {
      "bundles": ["dsh-better-terminal"]
    }
  }
}
```

然后在 profile 目录执行 `pnpm install`（或让插件管理器重装一次）。

### 装完请完整重启 DSH

Host 半段（`index.js`）是进程内的原型补丁，模块在进程内有 ESM 缓存，热重载拿不到新代码，所以**第一次安装和每次升级 Host 半段后都要完整退出并重开 DSH**；客户端半段（`client.js`）刷新页面即可。

重启后：

- 设置里多出 **「终端」** 一节（带图标）；
- 右侧栏终端的 **「新建终端」⌄ 菜单** 里出现你配置的终端。

### 更新

在插件管理器里重装同一规格，或在 profile 里 `pnpm update dsh-better-terminal`，然后重启 DSH。`github:` 规格钉的是安装那一刻解析到的提交，要拿到新提交需要显式更新。

## 设置项

| 项目 | 说明 |
| --- | --- |
| 名称 | 菜单与标签页显示的名字，留空则用可执行文件名 |
| 启动命令 | 绝对路径或 `PATH` 中的命令，例如 `pwsh.exe`、`C:\Program Files\Git\bin\bash.exe` |
| 启动参数 | 按空格拆分，含空格的参数用双引号包裹；原样传给 shell，保留它自己的启动语义 |
| 环境变量 | 每行一条 `KEY=VALUE`，叠加在系统环境之上 |
| 在菜单中显示 | 关掉后该终端不出现在 shell 菜单，但仍保留在配置里 |
| 设为默认 | 决定「新建终端」直接打开哪个 |
| 配色方案 | 写进终端屏幕的 16 个 ANSI 颜色 |
| 终端字体 | 直接写入 DSH 的「外观 → 终端字体」（`ui-theme.terminalFontFamily`），不在插件里存第二份 |

保存会写进 profile 的 `cordis.patch.yml`，同一 Host 上的所有窗口共享；配置项都是 volatile 字段，保存后不重启插件即可生效。

内置的添加预设：PowerShell 7、Windows PowerShell、命令提示符、Git Bash、WSL、Nushell、自定义。

## 为什么需要「终端外观」

**颜色。** DSH 的终端只从应用主题取前景色和背景色，16 个 ANSI 颜色一个都没设，于是回落到 xterm.js 内置的 **Tango** 调色板。而 Windows Terminal 默认是 **Campbell**，同一个蓝色分别是 `#3465A4` 和 `#0037DA` —— 于是同一个 prompt 在 Windows Terminal 里鲜艳，在这里发暗。

渲染器换不掉（xterm 实例属于另一个包），但终端支持程序用 **OSC 4** 改这 16 个颜色。所以 Host 侧在每次 attach、收到屏幕快照之后，把选定的 16 色当成普通终端输出推进去，DSH 自己的主题观察器会记住它们，切主题重绘也不会丢；保存配色后约 1 秒内，**已经打开的标签也会重绘**。

**字体。** 终端用 DSH 的字体栈（`ui-monospace, …, Consolas`）。prompt 主题里的 Powerline 箭头、分支图标属于私用区字符，Consolas 没有对应字形，就渲染成方块。把字体换成 Windows Terminal 里同样的那个（例如 `JetBrains Mono`），箭头和图标就回来了。这一项刻意不复制：页面直接编辑 DSH 自己的 `ui-theme` 设置，两处永远一致。

## 工作原理

**Host 半段**（`index.js`）在已挂载的终端控制器上做原型补丁：

- `shells()` —— 在自动发现的 shell 之前插入配置的终端（路径形如 `bt:<id>`）。
- `userLaunch()` —— 用配置的命令、参数和环境启动，而不是推导出来的默认值。
- 通过包装私有的 `terminal()` 查找，给 `BrowserTerminal.attach` 装一层包装，在首帧快照之后下发 `OSC 4` 调色板。

Typert Gateway 每次调用都按方法名在实例上取实现，所以浏览器半段面对的仍是未改动的 `terminal` Remote 命名空间。控制器声明了 `static inject = ['subprocess', 'sandboxPolicy', 'workingDirectory', 'typert']`，冷启动时它比本插件更晚激活，因此补丁通过 `ctx.inject(['terminalController'], …)` 等待服务，而不是在 `apply` 里读一次。

**Client 半段**（`client.js`）只负责渲染设置页：注册 `settings.section`（顺序 55）和对应图标，通过 `configForms` 读写配置，字体则写 `ui-theme` 命名空间。

**配置** 是手写的 Standard Schema 对象（没有依赖）：`validate` 给 Cordis 解析配置，`toJSON` 给出 schemastery 信封供设置投影和浏览器重新水合，整棵树是 volatile 引用，所以保存是原地更新而不是重启插件。

## 常见问题

**菜单里没有配置的终端。** 先确认插件在插件管理里是启用的；再确认设置里能看到「终端」这一节（能，说明客户端半段已加载）。若两者都正常，多半是 Host 半段没重启 —— 完整退出 DSH 再开一次。仍不行就开一个终端看菜单是不是显示了红色报错（那说明 `shells()` 抛异常）。

**颜色没变。** 看「配色方案」是不是「不修改」；改完要 **保存**，已打开的标签约 1 秒后重绘。

**字体没生效。** 字体名必须和系统里装的一模一样（大小写照抄），否则静默回落到 Consolas，方块会回来。可以在页面下的「本机检测到」标签里点一个现成的名字。

**点了终端开不出来。** 标签页里会显示带名字的错误，通常是启动命令解析不到（路径写错，或 `PATH` 里没有该命令）。

**`git-bash.exe` 不行。** 它会另开一个窗口，不能作为终端；请用 Git 安装目录下的 `bin\bash.exe`。

## 已知限制

- 渲染器属于 DSH，插件换不掉：**字号、滚动缓冲、光标形状、连字**仍由 DSH 的设置决定，这里只管颜色和字体名。
- 终端开着 `minimumContrastRatio: 4.5`，对比度不足的颜色会被自动提亮，个别颜色可能比 Windows Terminal 略亮，做不到逐像素一致。
- 配色对同一 Host 上的**所有**侧栏终端生效，包括 agent 自己打开的终端。
- 配置的路径是合成身份（`bt:<id>`），不指向真实文件，不要把它当可执行文件填到别处。
- 启动命令解析不到时，终端仍会出现在菜单里，点击后在标签页里报出**带名字的错误**，而不是静默换成别的 shell。

## 开发

```powershell
# 用 harness 自带的运行时跑三套用例（可读 asar 的 node）
.\test\run.ps1
```

三套用例都是普通 Node ESM 脚本，用 harness 自己的运行时执行（`ELECTRON_RUN_AS_NODE=1`），因为 `test/config-contract.test.mjs` 要按绝对路径加载已安装的 `schemastery` 和 `cosmokit`，拿真实的投影代码来校验配置契约：

- `test/host-patch.test.mjs` —— 控制器补丁：菜单组成、启动、实时保存、身份冲突、调色板下发与重绘、卸载还原、**服务晚于插件挂载**的冷启动顺序。
- `test/config-contract.test.mjs` —— 手写的 `Config` 对 Cordis 解析路径、设置投影和浏览器重新水合的行为。
- `test/client-page.test.mjs` —— 设置页：各阶段渲染、预设插入、保存载荷、放弃更改、配色与字体编辑、中英字典键一致。

补丁依赖下面这些内部成员，DSH 升级后如果菜单或配色失效，先对照检查它们：

`TerminalController.prototype.{shells,userLaunch,terminal}`、`BrowserTerminal.prototype.attach`，以及实例上的 `owners`、`followers`、`sequence`、`broadcast()`、`advance()`。

另有两条与 0.3.0 有关的约束：

- `@deepseek-ai/dsh-client-modules` 的 `hasSyncedFields()` 会遍历 `Config` 对象的顶层 `dict`，缺了会抛 `client-modules: object schema has no dict`，而这个调用在配置投影服务里没有兜住，会连累**所有**插件。手写 `Config` 因此声明了 `dict`，每个字段是一个 volatile 节点（`configField()`），只用于该投影，不参与校验。
- 终端控制器的 `terminal()` 查找仍是私有方法；0.3.0 给它新增了邻居（`handBack()`），但本插件依赖的 `attach()` 形态未变。

## 许可

[Apache License 2.0](LICENSE)，许可文本取自 GitHub Licenses API。

---

## English summary

A **DSH (DeepSeek Harness) plugin** — not a standalone app. It extends the sidebar terminal with named profiles (command, arguments, environment), a default terminal, and the ANSI palette and font the screen actually renders with.

The shipped terminal derives a shell's arguments from its file name, cannot attach environment variables, and leaves the sixteen ANSI colors to xterm.js' built-in Tango palette — so the same prompt looks muted next to Windows Terminal's Campbell. This plugin extends the mounted terminal controller in place: `shells()` reports the configured profiles, `userLaunch()` starts them, and the attach path sends the chosen palette as OSC 4 output. The terminal font is not duplicated — the settings page edits DSH's own `ui-theme` setting.

**Install** it into a DSH profile through the plugin manager with the spec `github:cyrxdzj/dsh-better-terminal` (or `link:` a local checkout). Everything lives in **Settings → Terminal**; a full DSH restart is required after install or after upgrading the Host half.

Written against `@deepseek-ai/dsh-*` 0.2.2-rc.5 and 0.3.0-rc.1 internals. Run `.\test\run.ps1` for the suites. Licensed under Apache-2.0.
