# Windows version of the Makefile: ./tasks.ps1 <task>
param(
    [Parameter(Position = 0)]
    [ValidateSet('setup', 'dev', 'full', 'seed', 'stop', 'test', 'lint', 'format', 'notebook', 'openapi')]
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
    'dev' { Invoke-Step 'docker compose up --build' }
    'full' {
        $env:MLFLOW_TRACKING_URI = 'http://mlflow:5000'
        Invoke-Step 'docker compose --profile full up --build'
    }
    'seed' { Invoke-Step 'docker compose exec api python -m veridair_api.seed --research' }
    'stop' { Invoke-Step 'docker compose --profile full down' }
    'test' { Invoke-Step "$uv run pytest" }
    'lint' {
        Invoke-Step "$uv run ruff check ."
        Invoke-Step "$uv run ruff format --check ."
        Invoke-Step "$uv run mypy packages/veridair_ml/src apps/api/veridair_api"
    }
    'format' { Invoke-Step "$uv run ruff check . --fix"; Invoke-Step "$uv run ruff format ." }
    'notebook' { Invoke-Step "$uv run jupyter nbconvert --to notebook --execute --inplace notebooks/01_course_core_knn.ipynb notebooks/02_calibration.ipynb notebooks/03_drift_uncertainty.ipynb" }
    'openapi' { Invoke-Step "$uv run python scripts/export_openapi.py" }
}
