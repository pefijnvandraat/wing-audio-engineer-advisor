param(
    [ValidateRange(1024, 65535)]
    [int]$Port = 8765
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$project = Join-Path $root 'bridge\WingAudioEngineerBridge.csproj'
if (-not (Get-Command dotnet -ErrorAction SilentlyContinue)) {
    throw 'Install the .NET 10 SDK before starting the advisor.'
}
if (@(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue).Count -gt 0) {
    throw "Port $Port is already in use. Stop that service or choose another port with -Port."
}

$env:WING_ADVISOR_PORT = [string]$Port
$url = "http://127.0.0.1:$Port/"
$process = Start-Process -FilePath 'dotnet' -ArgumentList @('run', '--no-restore', '--project', "`"$project`"") -PassThru
Write-Host "Starting the local, read-only advisor (process $($process.Id))."
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    Start-Sleep -Milliseconds 500
    if ($process.HasExited) {
        throw "The advisor exited before becoming ready. Run dotnet run --no-restore --project `"$project`" in a terminal to see the error."
    }
    try {
        $health = Invoke-RestMethod "${url}api/healthz" -TimeoutSec 1
        if ($health.status -eq 'ready') {
            Start-Process $url
            Write-Host "Ready: $url"
            Write-Host "To stop the launcher process and its child, close its terminal window or use Ctrl+C there."
            exit 0
        }
    }
    catch [System.Net.Http.HttpRequestException] { }
    catch [System.Net.WebException] { }
    catch [System.Threading.Tasks.TaskCanceledException] { }
}
throw "The advisor did not become ready at $url. Check the process window for errors."
