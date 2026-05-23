# Registra el Dashboard Almacenes como Servicio de Windows con NSSM
# NSSM debe estar descargado en la misma carpeta (nssm.exe)
# Descarga: https://nssm.cc/download
#
# Ejecutar como Administrador

param(
    [string]$NombreServicio = "DashboardAlmacenes",
    [string]$Puerto = "5001"
)

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$nssm      = Join-Path $scriptDir "nssm.exe"

# Priorizar el venv del proyecto (tiene Flask y waitress instalados)
$pythonVenv = Join-Path $scriptDir "venv\Scripts\python.exe"
$pythonCandidatos = @(
    $pythonVenv,
    "C:\Users\ealonso\AppData\Local\Programs\Python\Python313\python.exe",
    "C:\Program Files\Python313\python.exe",
    "C:\Program Files\Python312\python.exe"
)
$python = $pythonCandidatos | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not (Test-Path $nssm)) {
    Write-Host "ERROR: No se encontro nssm.exe en $scriptDir" -ForegroundColor Red
    Write-Host "Descarga NSSM de https://nssm.cc/download y copia nssm.exe aqui." -ForegroundColor Yellow
    exit 1
}

if (-not $python) {
    Write-Host "ERROR: Python no encontrado." -ForegroundColor Red
    exit 1
}
Write-Host "Usando Python: $python" -ForegroundColor Cyan

# Detener e instalar servicio
& $nssm stop    $NombreServicio 2>$null
& $nssm remove  $NombreServicio confirm 2>$null

& $nssm install $NombreServicio $python "$scriptDir\app.py"
& $nssm set     $NombreServicio AppDirectory $scriptDir
& $nssm set     $NombreServicio Description  "Dashboard Almacenes - Enkontrol"
& $nssm set     $NombreServicio Start        SERVICE_AUTO_START
& $nssm set     $NombreServicio AppStdout    "$scriptDir\dashboard_almacenes.log"
& $nssm set     $NombreServicio AppStderr    "$scriptDir\dashboard_almacenes_err.log"

Start-Service $NombreServicio

Write-Host ""
Write-Host "=============================================" -ForegroundColor Green
Write-Host "  Servicio '$NombreServicio' instalado"      -ForegroundColor Green
Write-Host "  URL: http://10.10.5.126:$Puerto"          -ForegroundColor Green
Write-Host "  Abre el puerto en el firewall:"           -ForegroundColor Yellow
Write-Host "  netsh advfirewall firewall add rule name=`"Dashboard Almacenes`" dir=in action=allow protocol=TCP localport=$Puerto"
Write-Host "=============================================" -ForegroundColor Green
