# dsh-better-terminal

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](LICENSE)

一个 **DSH（DeepSeek Harness）插件**，给右侧栏终端补上它缺的那部分配置：**多个终端、默认终端、后台预加载、终端实际渲染出来的配色与字体**，以及 AI Agent 自己使用的 **LLM 终端**（PowerShell 可执行文件与输出编码）。

DSH 自带的终端只会打开执行环境自己报告的那个 shell：启动参数由可执行文件名推导出来，没法加环境变量，也没法改观感。这个插件保留那套行为，把缺的补上。右侧栏终端与 AI Agent 的 `pwsh` 工具是两套环境，插件分别配置它们。装好后，所有配置都在 **设置 → 终端**。

## 功能

- **多终端配置**：每个终端有自己的名称、启动命令（绝对路径或 `PATH` 里的命令）、启动参数、环境变量，以及「在菜单中显示」开关。
- **菜单顺序可控**：配置的终端排在自动发现的 shell 之前，默认终端排第一；与某个终端启动同一可执行文件的自动项会被隐藏，避免重复。
- **默认终端**：点「新建终端」直接用它；在 shell 菜单里另选一个，会改变下一次的选择（沿用 DSH 自己的记忆行为）。
- **真实终端**：每个配置项都开一个真正的 PTY 标签，`TERM=xterm-256color`，并默认注入 `COLORTERM=truecolor`（可被覆盖），所以全屏 TUI、256 色和 24 位色都正常。
- **后台预加载**：每个终端可选「不预加载 / 按需待命 / 始终待命」。按需待命只在该类型没有打开终端时后台备好一个；始终待命始终保留一个，新建时直接接管同一个 PTY 并立刻再补一个。
- **终端外观**：6 种 ANSI 配色方案（Campbell、Campbell Powershell、One Half Dark、Solarized Dark、Dracula、不修改），以及终端字体。
- **LLM 终端**：单独配置 AI Agent 的 `pwsh` 工具使用的 PowerShell 可执行文件（`pwsh.exe` / `powershell.exe` 等，留空自动），以及输出编码（UTF-8 推荐、GBK·CP936、GB18030）。UTF-8 下额外给 Python 等原生程序注入 `PYTHONIOENCODING=utf-8` / `PYTHONUTF8=1`；GBK / GB18030 下改写 PowerShell 输出编码并按字节真实解码，跨 chunk 的半字符也不会乱码。保存后下一条 LLM 命令生效，不影响右侧栏终端。
- **零配置即原生**：不配置任何终端时，菜单和外观与 DSH 原生完全一致。

## 安装

本插件是一个 DSH **bundle**，代码是纯 JS、无需构建；装进某个 profile 即可使用。

**要求**：带侧栏终端的 DSH（`@deepseek-ai/dsh-api-terminal-controller`）。本插件针对 `@deepseek-ai/dsh-*` **0.2.2-rc.5** 与 **0.3.0-rc.2** 的内部结构开发和测试。

### 方式一：从 GitHub 安装（推荐）

在 DSH 的插件管理里添加安装规格：

```
github:cyrxdzj/dsh-better-terminal
```

等价写法：`https://github.com/cyrxdzj/dsh-better-terminal`。需要锁定版本时用 tag 或提交：

```
github:cyrxdzj/dsh-better-terminal#v0.3.0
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
| 预加载 | 不预加载（默认）/ 按需待命 / 始终待命；隐藏终端不出现在标签里，但占用会话终端名额 |
| 设为默认 | 决定「新建终端」直接打开哪个 |
| 配色方案 | 写进终端屏幕的 16 个 ANSI 颜色 |
| 终端字体 | 直接写入 DSH 的「外观 → 终端字体」（`ui-theme.terminalFontFamily`），不在插件里存第二份 |
| LLM 终端位置 | AI Agent 的 `pwsh` 工具使用的 PowerShell 可执行文件（如 `pwsh.exe`、`powershell.exe`）；留空沿用 DSH 自动选择 |
| LLM 终端输出编码 | `UTF-8`（默认，推荐）、`GBK`（CP936）、`GB18030`；只作用于 AI Agent 的命令输出 |

保存会写进 profile 的 `cordis.patch.yml`，同一 Host 上的所有窗口共享；配置项都是 volatile 字段，保存后不重启插件即可生效。

内置的添加预设：PowerShell 7、Windows PowerShell、命令提示符、Git Bash、WSL、Nushell、自定义。

## LLM 终端（AI Agent 的 `pwsh` 工具）

DSH 里有两个终端环境：右侧栏终端走终端控制器的 PTY，由上面的终端列表配置；AI Agent 的 `pwsh` 工具走 `ctx.shell`（当前 profile 是 `dsh-pwsh-sandbox`，底层 `dsh-pwsh-local`）和 `ctx.subprocess`。本插件只配置后者，两套互不影响。

**终端位置。** 填写的可执行文件会替换 `ctx.shell.program.executable`（保留 `pwsh` 方言）；DSH 仍按 `-NoLogo -NoProfile -NonInteractive -Command` 启动它。sandbox 的 confine 路径通过 `this.argv()` 取 argv，所以同样生效。留空时完全沿用 DSH 的自动选择（当前环境通常是 Windows PowerShell 5.1）。

**输出编码。** 默认的 UTF-8 保留 DSH 原生 UTF-8 解码路径，并只给未显式设置的环境补上 `PYTHONIOENCODING=utf-8` 与 `PYTHONUTF8=1` —— 这修掉了 `python` 等原生程序按系统代码页（中文 Windows 是 GBK）输出、被 DSH 当成 UTF-8 解码而乱码的问题。选 GBK（936）或 GB18030（54936）时，PowerShell 的 `[Console]::OutputEncoding` / `$OutputEncoding` 前导语句（preamble）会换成对应代码页，Python 的 `PYTHONIOENCODING` 也随之对齐（`PYTHONUTF8=0`，避免全局 UTF-8 模式把输出顶成 UTF-8）；同时插件包装 `ctx.subprocess.spawn`，按 `handle.collected` 里 `reader.snapshot()` 的原始字节用 `TextDecoder` 真实解码 stdout/stderr。增量读取时，末尾不完整的多字节序列会留到下一次读取（不会返回替换字符或丢字），`handle.done` 结束后再完整解码。

内部通过 `shell.resolve()` 往 spec 环境注入一个编码标记；`subprocess.spawn` 包装读到后，会在真正 spawn 之前把它从 env 里移除，子进程看不到它。配置在每条命令上重新读取，保存后下一条命令生效；插件卸载或 shell / subprocess 服务释放时会还原所有覆盖（`program`、`argv`、`resolve`、`spawn`）。shell / subprocess 晚挂载也能工作。

**限制。** 只面向 PowerShell 系（`pwsh` 方言）；如果挂载的是 bash 执行器，终端位置与编码设置会被安全忽略，不会破坏 bash 命令。非 UTF-8 解码依赖 reader 的 `snapshot()`；没有 `snapshot()` 的替代实现回退到 DSH 原生 UTF-8 解码。GBK / GB18030 依赖 `[System.Text.Encoding]::GetEncoding()` 在目标 PowerShell 中可用（Windows PowerShell 5.1 与 PowerShell 7 均支持）。`spillPath` 指向的原始文件仍是所选编码的字节；直接通过 `ctx.subprocess.spawn` 发起的非 shell 进程不会被解码。

## 为什么需要「终端外观」

**颜色。** DSH 的终端只从应用主题取前景色和背景色，16 个 ANSI 颜色一个都没设，于是回落到 xterm.js 内置的 **Tango** 调色板。而 Windows Terminal 默认是 **Campbell**，同一个蓝色分别是 `#3465A4` 和 `#0037DA` —— 于是同一个 prompt 在 Windows Terminal 里鲜艳，在这里发暗。

渲染器换不掉（xterm 实例属于另一个包），但终端支持程序用 **OSC 4** 改这 16 个颜色。所以 Host 侧在每次 attach、收到屏幕快照之后，把选定的 16 色当成普通终端输出推进去，DSH 自己的主题观察器会记住它们，切主题重绘也不会丢；保存配色后约 1 秒内，**已经打开的标签也会重绘**。

**字体。** 终端用 DSH 的字体栈（`ui-monospace, …, Consolas`）。prompt 主题里的 Powerline 箭头、分支图标属于私用区字符，Consolas 没有对应字形，就渲染成方块。把字体换成 Windows Terminal 里同样的那个（例如 `JetBrains Mono`），箭头和图标就回来了。这一项刻意不复制：页面直接编辑 DSH 自己的 `ui-theme` 设置，两处永远一致。

## 后台预加载

`新建终端` 慢，多半慢在启动 shell 和加载 prompt 的那一下。预加载让插件在后台提前启动一个**隐藏终端**：它是真实的 PTY（同一条启动命令、参数与环境），但不出现在终端列表、watch 名单或侧边栏标签里；点「新建终端」时，新标签直接**接管这个隐藏终端**（浏览器拿到的仍是它自己请求的 id，进程还是同一个），所以几乎立刻就能用。接管后，`始终待命` 会马上再补一个隐藏终端；`按需待命` 则只要该类型还有任何一个终端开着就不再准备，直到全部关闭后重新准备。

每个终端卡片上的「预加载」有三种取值：

| 模式 | 行为 |
| --- | --- |
| 不预加载（`none`，默认） | 与未启用本功能时完全一样 |
| 按需待命（`on-demand`） | 当该类型（同一 `bt:<id>` 终端）没有任何已打开终端时，后台准备一个隐藏终端；只要存在一个该类型终端就不准备；最后一个关闭后重新准备 |
| 始终待命（`always`） | 始终在后台保留一个该类型隐藏终端；新建时接管它，并立刻再补一个 |

预加载按 **Session** 生效：只有被侧边栏 `watch`、打开 shell 菜单（`shells`）、新建终端（`create`）或关闭终端（`close`）触发过、且当前有活跃 Agent 的 Session 才会准备；不同 Session 各自独立，不会互相借用。离线/未激活的 Session 不会为了预加载被唤醒。新建请求没有指定 shell 时按当前默认终端匹配；指定了已失效的 `bt:<id>` 时和「新建终端」本身一样回落到默认终端。

**隐藏终端占名额。** 隐藏终端是控制器 `owner` 里真实存在的终端，因此计入 `maxTerminals` 配额。配额不够时插件不会绕过上限，而是降级为不预加载；如果用户新建普通终端或 Agent 打开终端时名额被未接管的隐藏终端占满，插件会先关闭一个隐藏终端腾位置，再走原生创建，避免点不出终端。配额释放后，定时 reconcile 会重新补齐。reconcile 还会处理配置热更新（命令、参数、环境、启用开关、预加载模式）、工作目录变化（旧目录的预加载不会被复用）、隐藏终端自行退出或被控制器的空闲回收清理、以及后台启动失败后的退避重试。`none` 或删除/禁用某个终端时，它未接管的隐藏终端会被关掉；**已经接管给用户的终端不受影响**，照样可以继续使用和关闭。

插件卸载时，仍在使用的接管终端会先在控制器里改回浏览器请求的 id，再清理未接管的隐藏终端并还原所有原型补丁；用户正在用的终端不会被卸载杀死。

## 工作原理

**Host 半段**（`index.js`）在已挂载的终端控制器上做原型补丁：

- `shells()` —— 在自动发现的 shell 之前插入配置的终端（路径形如 `bt:<id>`）。
- `userLaunch()` —— 用配置的命令、参数和环境启动，而不是推导出来的默认值。
- 通过包装私有的 `terminal()` 查找，给 `BrowserTerminal.attach` 装一层包装，在首帧快照之后下发 `OSC 4` 调色板。
- `create/close/list/retain/attach/watch`（以及 `openForAgent`）—— 预加载扩展：用原始 `create()` 以内部隐藏 id 启动隐藏终端；用户 `create()` 命中预加载时建立 `requestedId <-> hiddenId` 别名并沿用同一个 PTY。`owner.terminals` 的键仍是隐藏 id；`list()`/`watch()` 过滤未接管的隐藏终端、把已接管的映射回 requestedId；`attach()` 收到的 snapshot/state 帧会把 `info.id` 改写为 requestedId；`retain/close/rename/readScreen` 等按别名翻译。定时 reconcile 负责补齐、回收与重建，卸载时迁移别名并还原全部补丁。

Typert Gateway 每次调用都按方法名在实例上取实现，所以浏览器半段面对的仍是未改动的 `terminal` Remote 命名空间；被包装的方法保持原来的参数名与顺序（Gateway 会按源码签名解析 `@Remote` 方法，例如 `agent` 对应 wire 字段 `agentId`）。控制器声明了 `static inject = ['subprocess', 'sandboxPolicy', 'workingDirectory', 'typert']`，冷启动时它比本插件更晚激活，因此补丁通过 `ctx.inject(['terminalController'], …)` 等待服务，而不是在 `apply` 里读一次。`watch` 只给 Session id，预加载通过 `ctx.get('agents').get(sessionId)` 读取活跃 Agent，不会调用会恢复会话的 `resolveAgent`。

**Client 半段**（`client.js`）只负责渲染设置页：注册 `settings.section`（顺序 55）和对应图标，通过 `configForms` 读写配置，字体则写 `ui-theme` 命名空间。

**配置** 是手写的 Standard Schema 对象（没有依赖）：`validate` 给 Cordis 解析配置，`toJSON` 给出 schemastery 信封供设置投影和浏览器重新水合，整棵树是 volatile 引用，所以保存是原地更新而不是重启插件。

`profiles[].preload` 是后来加的字段：旧配置没有它，规范化为 `none`；未知取值也落回 `none`。配置信封里终端对象声明了该字段，设置投影和浏览器水合往返都不会丢。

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
- LLM 终端设置只作用于 PowerShell 方言的 `ctx.shell`；在 bash 执行器上不会生效。它的 GBK / GB18030 解码依赖 `subprocess` reader 的 `snapshot()`，没有该方法的实现会回退到 DSH 原生 UTF-8 解码。
- 预加载的隐藏终端占用会话终端名额（默认 `maxTerminals=8`）。给很多终端开「始终待命」会挤占名额；名额用完时降级为不预加载，不会突破上限。
- 预加载只对已触发的活跃 Session 生效，离线 Session 不会预热；隐藏终端闲置超过控制器 `unattendedTimeoutMs`（默认 2 小时）会被 DSH 的空闲回收关掉，随后由 reconcile 重建。
- 预加载失败（启动命令找不到等）会记录并退避重试，不影响正常新建终端；修复配置后下一次 reconcile 即恢复。

## 开发

```powershell
# 用 harness 自带的运行时跑五套用例（可读 asar 的 node）
.\test\run.ps1
```

五套用例都是普通 Node ESM 脚本，用 harness 自己的运行时执行（`ELECTRON_RUN_AS_NODE=1`），因为 `test/config-contract.test.mjs` 要按绝对路径加载已安装的 `schemastery` 和 `cosmokit`，拿真实的投影代码来校验配置契约：

- `test/host-patch.test.mjs` —— 控制器补丁：菜单组成、启动、实时保存、身份冲突、调色板下发与重绘、卸载还原、**服务晚于插件挂载**的冷启动顺序。
- `test/llm-terminal.test.mjs` —— LLM 终端：终端位置覆盖、sandbox confine 路径、UTF-8 环境注入、GBK / GB18030 跨 chunk 字节解码、内部标记不泄漏、实时保存、卸载还原、服务晚挂载与非 PowerShell 降级。
- `test/config-contract.test.mjs` —— 手写的 `Config` 对 Cordis 解析路径、设置投影和浏览器重新水合的行为。
- `test/client-page.test.mjs` —— 设置页：各阶段渲染、预设插入、保存载荷、放弃更改、配色与字体编辑、中英字典键一致。
- `test/preload.test.mjs` —— 预加载：三种模式、按需待命在最后一个终端关闭后补齐、始终待命接管后立即补位、隐藏终端不进入 `list()`/`watch()`、`attach` 快照/状态帧改 id、关闭失败与重试、cwd/profile 变化重建、隐藏退出与空闲回收、配置实时切换、容量降级与让位、卸载迁移与保留已接管终端、会话 owner 销毁、预加载失败隔离、等待进行中的预加载。

补丁依赖下面这些内部成员，DSH 升级后如果菜单、配色或预加载失效，先对照检查它们：

`TerminalController.prototype.{shells,userLaunch,terminal,create,close,list,retain,attach,watch,openForAgent}`、`BrowserTerminal.prototype.attach`，以及实例上的 `owners`（`terminals`/`pending`/`allocations`/`closedIds`/`lifetime`）、`config.maxTerminals`、`changed()`、`execution()`、`followers`、`sequence`、`broadcast()`、`advance()`、`monitor()`、`setStateListener()`。

LLM 终端补丁（`lib/llm-terminal.js`）依赖 `ctx.shell`（`PwshLocalExecutor` / `SandboxPwshExecutor`）实例上的 `program`、`argv`、`resolve`，`ctx.subprocess` 实例上的 `spawn`，collect reader 的 `snapshot()`，以及 Cordis 服务代理上的 `Symbol.for('cordis.original')`；它通过 `ctx.inject(['shell', 'subprocess'], …)` 等待服务并支持晚挂载。

另有三条与 0.3.0 有关的约束：

- `@deepseek-ai/dsh-client-modules` 的 `hasSyncedFields()` 会遍历 `Config` 对象的顶层 `dict`，缺了会抛 `client-modules: object schema has no dict`，而这个调用在配置投影服务里没有兜住，会连累**所有**插件。手写 `Config` 因此声明了 `dict`，每个字段是一个 volatile 节点（`configField()`），只用于该投影，不参与校验。
- 终端控制器的 `terminal()` 查找仍是私有方法；0.3.0 给它新增了邻居（`handBack()`），但本插件依赖的 `attach()` 形态未变。
- `attach()` 在源码类型上是 `RemoteStream`，运行时控制器返回的是 `AsyncIterable`；预加载在它外面包一层 async generator 改写帧 id，取消/返回仍沿途传递。`watch()` 只拿到 `sessionId`，所以预加载用 `ctx.get('agents').get(sessionId)` 取活跃 Agent（不调用 `resolveAgent`，避免唤醒离线会话）。

## 许可

[Apache License 2.0](LICENSE)，许可文本取自 GitHub Licenses API。

---

## English summary

A **DSH (DeepSeek Harness) plugin** — not a standalone app. It extends the sidebar terminal with named profiles (command, arguments, environment), a default terminal, optional background preloading, and the ANSI palette and font the screen actually renders with; it also configures the separate **LLM terminal** the AI agent's own `pwsh` tool runs through.

The shipped terminal derives a shell's arguments from its file name, cannot attach environment variables, and leaves the sixteen ANSI colors to xterm.js' built-in Tango palette — so the same prompt looks muted next to Windows Terminal's Campbell. This plugin extends the mounted terminal controller in place: `shells()` reports the configured profiles, `userLaunch()` starts them, and the attach path sends the chosen palette as OSC 4 output. The terminal font is not duplicated — the settings page edits DSH's own `ui-theme` setting.

The AI agent's shell is a different seam (`ctx.shell` over `ctx.subprocess`, normally `dsh-pwsh-sandbox` over `dsh-pwsh-local`), so it has its own settings: **LLM terminal location** replaces `shell.program.executable` while keeping the `pwsh` dialect and DSH's `-NoLogo -NoProfile -NonInteractive -Command` launch (the sandbox confine path uses `this.argv()`, so it follows); **output encoding** stays UTF-8, keeping DSH's native decoder and adding `PYTHONIOENCODING=utf-8` / `PYTHONUTF8=1` defaults so Python and other native programs emit UTF-8 instead of the system code page, or switches PowerShell to GBK (code page 936) / GB18030 (54936) and decodes collected stdout/stderr from `snapshot()` bytes with `TextDecoder`, holding incomplete multibyte tails across incremental reads until `handle.done` settles. Config is read per command, so a save applies to the next command, and all overrides (`program`/`argv`/`resolve`/`spawn`) are restored on unload. This half targets Windows PowerShell; on a bash dialect shell the settings are safely ignored.

Each profile also has a **preload** strategy: `none` (default), `on-demand` (keep one hidden terminal ready only while no terminal of that profile is open), or `always` (keep one standing by and refill it immediately after a takeover). A hidden terminal is a real PTY created under an internal id and kept out of `list()`/`watch()`; when you open a terminal of that profile, the plugin aliases your requested id to it so the same process is reused, rewrites the id inside attach snapshots/state frames, and drops untaken hidden terminals when the profile or mode no longer wants them. Preloading is scoped to active Sessions triggered by `watch`/`shells`/`create`/`close`, counts against `maxTerminals`, degrades rather than exceeding the quota, retires an unclaimed standby to make room for an ordinary or Agent terminal, and is reconciled on a timer for config/cwd changes, exits, idle reclamation and capacity recovery. On unload, live aliases are migrated back to their requested ids before the original methods are restored, so taken-over terminals survive; hidden standbys are closed.

**Install** it into a DSH profile through the plugin manager with the spec `github:cyrxdzj/dsh-better-terminal` (or `link:` a local checkout). Everything lives in **Settings → Terminal**; a full DSH restart is required after install or after upgrading the Host half.

Written against `@deepseek-ai/dsh-*` 0.2.2-rc.5 and 0.3.0-rc.2 internals. Run `.\test\run.ps1` for the suites. Licensed under Apache-2.0.
