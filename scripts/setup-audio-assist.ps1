param([string]$Python = 'python')
$ErrorActionPreference = 'Stop'
$workspaceRoot = Split-Path -Parent $PSScriptRoot
$runtimeRoot = Join-Path $workspaceRoot '.local\audio-runtime'
if (!(Test-Path -LiteralPath (Join-Path $runtimeRoot 'Scripts\python.exe'))) {
    & $Python -m venv $runtimeRoot
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the isolated audio runtime.' }
}
$runtimePython = Join-Path $runtimeRoot 'Scripts\python.exe'
& $runtimePython -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.0.1 torchaudio==2.0.2
if ($LASTEXITCODE -ne 0) { throw 'Could not install official PyTorch CPU packages.' }
& $runtimePython -m pip install --index-url https://pypi.org/simple -r (Join-Path $PSScriptRoot 'audio-assist-requirements.txt')
if ($LASTEXITCODE -ne 0) { throw 'Could not install audio analysis dependencies.' }
Write-Output 'Local runtime ready. No model was downloaded or license accepted.'
