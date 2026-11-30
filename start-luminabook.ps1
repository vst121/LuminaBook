$ErrorActionPreference = 'Stop'

$projectRoot = $PSScriptRoot
$backendDirectory = Join-Path $projectRoot 'backend'
$frontendDirectory = Join-Path $projectRoot 'frontend'
$pythonExecutable = Join-Path $backendDirectory '.venv\Scripts\python.exe'
$pnpmCommand = Get-Command pnpm.cmd -ErrorAction SilentlyContinue

if (-not (Test-Path $pythonExecutable)) {
    throw 'The backend virtual environment is missing. Create backend\.venv and install backend\requirements.txt first.'
}
if (-not (Test-Path (Join-Path $frontendDirectory 'node_modules'))) {
    throw 'Frontend dependencies are missing. Run pnpm install in the frontend folder first.'
}
if (-not $pnpmCommand) {
    throw 'pnpm.cmd was not found. Install pnpm and reopen PowerShell.'
}

function Test-PortListening([int]$Port) {
    $client = [System.Net.Sockets.TcpClient]::new()
    try {
        $client.Connect('127.0.0.1', $Port)
        return $true
    } catch [System.Net.Sockets.SocketException] {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Test-ApiReady {
    try {
        $response = Invoke-RestMethod -Uri 'http://127.0.0.1:8000/api/health' -TimeoutSec 2
        return $response.status -eq 'ok'
    } catch {
        return $false
    }
}

function Test-WebReady {
    try {
        $response = Invoke-WebRequest -Uri 'http://127.0.0.1:4200/' -TimeoutSec 2 -UseBasicParsing
        return $response.StatusCode -eq 200 -and $response.Content.Contains('LuminaBook')
    } catch {
        return $false
    }
}

function Wait-ForService([scriptblock]$ReadyCheck, [string]$Name, $Process) {
    for ($attempt = 0; $attempt -lt 45; $attempt++) {
        if (& $ReadyCheck) {
            Write-Host "$Name is ready."
            return
        }
        if ($Process.HasExited) {
            throw "$Name stopped during startup (exit code $($Process.ExitCode))."
        }
        Start-Sleep -Seconds 2
    }
    throw "$Name did not become ready. Check its console window for errors."
}

if (-not (Test-ApiReady)) {
    if (Test-PortListening 8000) {
        throw 'Port 8000 is occupied by a service that is not the LuminaBook API.'
    }
    $apiProcess = Start-Process `
        -FilePath $pythonExecutable `
        -ArgumentList @('-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000') `
        -WorkingDirectory $backendDirectory `
        -PassThru
    Wait-ForService { Test-ApiReady } 'FastAPI' $apiProcess
} else {
    Write-Host 'FastAPI is already running.'
}

if (-not (Test-WebReady)) {
    if (Test-PortListening 4200) {
        throw 'Port 4200 is occupied by a service that is not the LuminaBook frontend.'
    }
    $frontendArguments = '/k "' + $pnpmCommand.Source + '" exec ng serve --proxy-config proxy.conf.json --host 127.0.0.1'
    $frontendProcess = Start-Process `
        -FilePath $env:ComSpec `
        -ArgumentList $frontendArguments `
        -WorkingDirectory $frontendDirectory `
        -PassThru
    Wait-ForService { Test-WebReady } 'Angular frontend' $frontendProcess
} else {
    Write-Host 'Angular frontend is already running.'
}

$appUrl = 'http://127.0.0.1:4200/'
Write-Host "Opening LuminaBook: $appUrl"
Start-Process $appUrl
