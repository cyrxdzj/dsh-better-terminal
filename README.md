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

## How it works

The Host half extends the mounted terminal controller in place: `shells()`
reports the configured profiles and `userLaunch()` starts them. The Browser half
only renders the settings page. Configuration is stored as live (volatile)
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
  live saves, identity collisions, teardown.
- `test/config-contract.test.mjs` — the hand-written `Config` against Cordis'
  resolution path, the settings projection, and the schema the browser rehydrates.
- `test/client-page.test.mjs` — the settings page: rendering per phase, preset
  insertion, save payload, discard, and dictionary parity.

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
- The sidebar terminal's emulator is not replaceable by a plugin, so appearance
  stays with DSH's own terminal (theme colors, font, scrollback). This plugin
  configures what is launched, not how it is drawn.
