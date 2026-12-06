# dsh-better-terminal

DSH's right-sidebar terminal opens whatever shell the execution environment
reports, with arguments derived from the executable's name and no way to attach
environment variables. This plugin keeps that feature and adds the configuration
it lacks: named terminal profiles with their own command, arguments and
environment, plus a default profile.

Everything lives in **Settings → Terminal**.

## What it does

- Adds one Settings section that lists the terminals you configured.
- Each profile has a display name, a launch command (absolute path or a command
  on `PATH`), arguments, environment variables and a "show in the menu" switch.
- Profiles appear in the terminal's own shell menu — default first, then the
  configured order — and each one opens as a real PTY tab titled with its name.
- The default profile is what the plain **New terminal** action opens.
- With no profiles configured, the menu is exactly the shell discovery DSH ships.
- **Appearance**: an ANSI color scheme (Campbell, Campbell Powershell, One Half
  Dark, Solarized Dark, Dracula, or "leave unchanged") and the terminal font.

## Why appearance needs its own switch

The shipped sidebar terminal takes only the foreground and background color from
the application theme; the sixteen ANSI colors are left to xterm.js, which fills
them from its built-in **Tango** palette. A prompt therefore looks markedly
darker here than in Windows Terminal, whose default is **Campbell**: the same
blue is `#3465a4` instead of `#0037DA`.

The terminal also renders with DSH's font stack (`ui-monospace, … Consolas`).
When a prompt theme uses Powerline or Nerd Font glyphs, the missing ones show up
as boxes — the font simply has no glyph for them.

This plugin fixes what it can reach without replacing the emulator:

- The chosen palette is written into the terminal as **OSC 4** output, right
  after the recovery snapshot, exactly as if the running program had printed it.
  The screen keeps those entries when it re-applies the application colors, and a
  saved change repaints terminals that are already open.
- The terminal font is **not** duplicated here: the page edits DSH's own
  `ui-theme` setting (`terminalFontFamily`), so the two never disagree. Pick the
  same face Windows Terminal uses (for example `JetBrains Mono`) and the arrows
  and branch icons come back.

## How it works

The Host half extends the mounted terminal controller in place: `shells()`
reports the configured profiles, `userLaunch()` starts them, and the terminal
lookup installs a wrap on the attach path that sends the palette. The Browser
half only renders the settings page. Configuration is stored as live (volatile)
fields of the plugin's own Config, so saving writes the profile patch and the
next terminal picks it up without a restart.

Arguments pass through exactly as written, so a shell keeps its own startup
semantics: `pwsh.exe -NoLogo`, `bash.exe -i`, `wsl.exe`, `nu.exe -l`. Every
profile also gets `COLORTERM=truecolor` (overridable) and the terminal's
`TERM=xterm-256color`, so full-screen programs, 256-color and 24-bit color work
the same way they do in the built-in terminal.

## Development

```powershell
# Install (or reinstall) the bundle into the current profile.
# Use the Harness plugin manager: add a local directory, target this folder.

# Run the suites with the harness runtime.
.\test\run.ps1
```

The suites are plain Node ESM scripts executed by the harness's own runtime
(`ELECTRON_RUN_AS_NODE=1`), because they load the installed `schemastery` and
`cosmokit` by absolute path to check the configuration contract against the
real projection code:

- `test/host-patch.test.mjs` — the controller patch: menu composition, launching,
  live saves, identity collisions, palette delivery and repaint, teardown.
- `test/config-contract.test.mjs` — the hand-written `Config` against Cordis'
  resolution path, the settings projection, and the schema the browser rehydrates.
- `test/client-page.test.mjs` — the settings page: rendering per phase, preset
  insertion, save payload, discard, palette and font editing, dictionary parity.

## Requirements and limits

- The package imports nothing, so it loads from any checkout path (including a
  `link:` install outside the profile): `Config` carries the schema contract
  directly instead of importing a schema library.
- One terminal per profile identity: two profiles on the same executable are
  allowed and stay distinct in the menu because the profile identity, not the
  file path, is what the menu remembers.
- A profile whose command cannot be resolved fails at launch with an error that
  names the profile and the command; the menu still lists it.
- `git-bash.exe` opens its own window and cannot serve as a terminal — use
  `bin\bash.exe` from the Git installation.
- The emulator belongs to DSH; this plugin cannot replace it. Scrollback, cursor
  shape, ligatures and font *size* stay with DSH's own settings, and the palette
  reaches the screen through terminal output rather than a renderer option — so
  a palette change repaints, but a font change only takes effect through the
  theme settings it edits.
- The palette is applied to every sidebar terminal on this Host, including ones
  the agent opens.
