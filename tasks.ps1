# Windows version of the Makefile: ./tasks.ps1 <task>
param(
    [Parameter(Position = 0)]
    [ValidateSet('setup', 'live', 'dev', 'full', 'seed', 'stop', 'offline', 'test', 'e2e', 'lint', 'format', 'notebook', 'openapi')]
    [string]$Task = 'test'
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Invoke-Step([string]$Command) {
    Write-Host "> $Command" -ForegroundColor DarkCyan
    Invoke-Expression $Command
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$uv = 'py -3.12 -m uv'
switch ($Task) {
    'setup' { Invoke-Step 'py -3.12 -m pip install uv==0.12.21'; Invoke-Step "$uv sync" }
    'live' {
        # Live data on this computer: no Docker, but it needs PostgreSQL and Node.js
        if (-not (Test-Path .venv)) { & $PSCommandPath setup }
        Invoke-Step '.venv/Scripts/python.exe scripts/live.py'
    }
    'dev' { Invoke-Step 'docker compose up --build' }
    'full' {
        $env:MLFLOW_TRACKING_URI = 'http://mlflow:5000'
        Invoke-Step 'docker compose --profile full up --build'
    }
    'seed' { Invoke-Step 'docker compose exec api python -m veridair_api.seed --research' }
    'stop' { Invoke-Step 'docker compose --profile full down' }
    'offline' {
        # The web app on recorded answers, with no Docker and no database
        Push-Location apps/web
        if (-not (Test-Path node_modules)) { Invoke-Step 'npm ci' }
        $env:API_URL = 'http://localhost:8000'
        Invoke-Step 'npm run build'
        $recording = Start-Process node 'demo/offline.mjs' -PassThru -NoNewWindow
        try { Invoke-Step 'npm start' } finally { Stop-Process $recording; Pop-Location }
    }
    'test' { Invoke-Step "$uv run pytest"; Invoke-Step 'npm --prefix apps/web test' }
    'e2e' { Invoke-Step 'npm --prefix apps/web run e2e' }
    'lint' {
        Invoke-Step "$uv run ruff check ."
        Invoke-Step "$uv run ruff format --check ."
        Invoke-Step "$uv run mypy packages/veridair_ml/src apps/agents/src apps/api/veridair_api scripts/live.py scripts/world.py"
        Invoke-Step 'npm --prefix apps/web run lint'
    }
    'format' { Invoke-Step "$uv run ruff check . --fix"; Invoke-Step "$uv run ruff format ." }
    'notebook' { Invoke-Step "$uv run python -m nbconvert --to notebook --execute --inplace notebooks/01_course_core_knn.ipynb notebooks/02_calibration.ipynb notebooks/03_drift_uncertainty.ipynb" }
    'openapi' { Invoke-Step "$uv run python scripts/export_openapi.py"; Invoke-Step 'npm --prefix apps/web run types' }
}
