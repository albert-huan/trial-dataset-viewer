param(
    [ValidateSet('python', 'wasm')][string]$Engine = 'wasm',
    [string]$CodeExe = (Join-Path $env:LOCALAPPDATA 'Programs\Microsoft VS Code\Code.exe'),
    [string]$Fixture = 'test/fixtures/adlb.xpt'
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path '.').Path
$file = (Resolve-Path $Fixture).Path
if (!(Test-Path $CodeExe)) { throw 'Pass the local VS Code executable with -CodeExe.' }
$run = Join-Path $root ('.wasm-tools\canvas-' + [guid]::NewGuid().ToString('N'))
$profile = Join-Path $run 'profile'
New-Item (Join-Path $profile 'User') -ItemType Directory -Force | Out-Null
$report = Join-Path $run 'report.json'
$settings = @{
    'sasdatasetsViewer.engine' = $Engine
    'workbench.editorAssociations' = @{ '*.xpt' = 'sasdatasetsViewer.editor'; '*.sas7bdat' = 'sasdatasetsViewer.editor'; '*.v8xpt' = 'sasdatasetsViewer.editor' }
    'workbench.startupEditor' = 'none'
    'files.hotExit' = 'off'
    'chat.disableAIFeatures' = $true
    'update.mode' = 'none'
} | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $profile 'User\settings.json'), $settings, [Text.UTF8Encoding]::new($false))
$env:SAS_CANVAS_PROBE_FILE = $report
Remove-Item Env:VSCODE_IPC_HOOK_CLI -ErrorAction SilentlyContinue
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$arguments = @('--new-window', '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust',
    "--user-data-dir=`"$profile`"", "--extensions-dir=`"$run\extensions`"",
    "--extensionDevelopmentPath=`"$root`"", "`"$file`"")
$process = Start-Process -FilePath $CodeExe -ArgumentList $arguments -PassThru -RedirectStandardError (Join-Path $run 'launch.stderr')
try {
    $deadline = (Get-Date).AddSeconds(45)
    while (!(Test-Path $report) -and ((Get-Date) -lt $deadline) -and !$process.HasExited) { Start-Sleep -Milliseconds 200 }
    if ($process.HasExited -and !(Test-Path $report)) { throw "VS Code exited ($($process.ExitCode)). Check $run\launch.stderr" }
    if (!(Test-Path $report)) { throw "No report. Check that the VS Code window is visible. Logs retained in $profile\logs" }
    Get-Content $report -Raw
} finally {
    if (!$process.HasExited) { & taskkill.exe /PID $process.Id /T /F | Out-Null }
}
