# Instalar dependencias Python para Dashboard Almacenes
# Ejecutar en el servidor con Python 3.12 instalado

$python = "C:\Users\ealonso\AppData\Local\Programs\Python\Python313\python.exe"
if (-not (Test-Path $python)) {
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd) { $python = $cmd.Source }
}
if (-not $python) {
    Write-Host "ERROR: No se encontro Python. Instala Python 3.12 primero." -ForegroundColor Red
    exit 1
}

Write-Host "Usando Python: $python" -ForegroundColor Cyan

& $python -m pip install --upgrade pip
& $python -m pip install flask pyodbc waitress

Write-Host ""
Write-Host "=========================================" -ForegroundColor Green
Write-Host "  Dependencias instaladas correctamente" -ForegroundColor Green
Write-Host "  Ahora ejecuta: Iniciar-Servidor.ps1"  -ForegroundColor Green
Write-Host "=========================================" -ForegroundColor Green
