# Run the plugin's test suites with the harness runtime.
#
# The suites load the installed schemastery/cosmokit by absolute path, so the
# Electron runtime (which resolves the ASAR) and its bundled Node are required.
# Set DSH_NODE_EXECUTABLE when the harness lives elsewhere.

$ErrorActionPreference = 'Stop'

$node = $env:DSH_NODE_EXECUTABLE
if (-not $node) {
  $node = Join-Path ${env:ProgramFiles} 'dsh\DeepSeek Harness.exe'
}
if (-not (Test-Path -LiteralPath $node)) {
  Write-Error "Cannot find the harness executable; set DSH_NODE_EXECUTABLE. Looked for: $node"
}

$env:ELECTRON_RUN_AS_NODE = '1'
$root = Split-Path -Parent $PSScriptRoot
$failures = 0

foreach ($suite in @('host-patch', 'llm-terminal', 'preload', 'config-contract', 'client-page')) {
  $file = Join-Path $PSScriptRoot "$suite.test.mjs"
  Write-Host "=== $suite ==="
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $node
  $psi.Arguments = '"' + $file + '"'
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $psi.WorkingDirectory = $root
  $process = [System.Diagnostics.Process]::Start($psi)
  $stdout = $process.StandardOutput.ReadToEndAsync()
  $stderr = $process.StandardError.ReadToEndAsync()
  if (-not $process.WaitForExit(120000)) {
    try { $process.Kill($true) } catch {}
    Write-Host 'TIMEOUT'
    $failures += 1
    continue
  }
  [Console]::Out.Write($stdout.Result)
  [Console]::Error.Write($stderr.Result)
  if ($process.ExitCode -ne 0) { $failures += 1 }
}

if ($failures -gt 0) {
  Write-Host "$failures suite(s) failed"
  exit 1
}
Write-Host 'All suites passed'
