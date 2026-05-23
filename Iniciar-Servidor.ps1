# Inicia el servidor Flask del Dashboard Almacenes
# Para uso manual / prueba. En produccion usar Instalar-Servicio-Windows.ps1

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $scriptDir

$python = "C:\Users\ealonso\AppData\Local\Programs\Python\Python313\python.exe"
if (-not (Test-Path $python)) {
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd) { $python = $cmd.Source }
}

Write-Host ""
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host "  Dashboard Almacenes"                    -ForegroundColor Cyan
Write-Host "  URL: http://10.10.5.126:5001"          -ForegroundColor Cyan
Write-Host "  Ctrl+C para detener"                   -ForegroundColor Cyan
Write-Host "=========================================" -ForegroundColor Cyan
Write-Host ""

& $python app.py
