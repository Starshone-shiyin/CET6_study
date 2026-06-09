$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
Write-Host "Starting CET6 practice app at http://localhost:8765"
$BundledPython = "C:\Users\starshone\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if (Test-Path $BundledPython) {
  & $BundledPython serve_app.py
} else {
  python serve_app.py
}
