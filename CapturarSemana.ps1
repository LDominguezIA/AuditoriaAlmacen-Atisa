# CapturarSemana.ps1
# Captura snapshot fresco de Enkontrol para almacenes seleccionados al crear una semana.
# Ejecutar con PowerShell 32-bit: C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe

param(
    [string]$DSN       = "EK_ADM43_11",
    [string]$Usuario   = "user_read",
    [string]$Password  = "lectura",
    [string]$Almacenes = "",   # IDs separados por coma: "1,200,368,103"
    [string]$OutFile   = "$PSScriptRoot\captura_temp.json"
)

Set-Location $PSScriptRoot

if (-not $Almacenes) {
    Write-Error "Parámetro -Almacenes requerido (IDs separados por coma)"
    exit 1
}

$alm_list = $Almacenes
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Capturando almacenes: $alm_list"

# ─── Conexión Sybase ────────────────────────────────────────────────────────
$conn = New-Object System.Data.Odbc.OdbcConnection("DSN=$DSN;UID=$Usuario;PWD=$Password")
try { $conn.Open() }
catch {
    Write-Error "ERROR conectando a Sybase: $_"
    exit 1
}

function QSybase($sql) {
    $cmd = $conn.CreateCommand()
    $cmd.CommandText = $sql
    $r = $cmd.ExecuteReader()
    $rows = @()
    while ($r.Read()) {
        $row = @{}
        for ($i = 0; $i -lt $r.FieldCount; $i++) {
            $row[$r.GetName($i)] = if ($r.IsDBNull($i)) { $null } else { $r.GetValue($i) }
        }
        $rows += $row
    }
    $r.Close()
    return $rows
}

# ─── Fechas ─────────────────────────────────────────────────────────────────
$hoy  = Get-Date
$ano  = $hoy.Year
$mes  = $hoy.Month
$meses    = @("ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic")
$mesesAcum = $meses[0..($mes-1)]

$colsEnt    = ($mesesAcum | ForEach-Object { "COALESCE(importe_ent_$_,0)" }) -join " + "
$colsSal    = ($mesesAcum | ForEach-Object { "COALESCE(importe_sal_$_,0)" }) -join " + "
$colsValor  = "(COALESCE(importe_ent_ini,0) + $colsEnt) - (COALESCE(importe_sal_ini,0) + $colsSal)"
$colsQtyEnt = ($mesesAcum | ForEach-Object { "COALESCE(existencia_ent_$_,0)" }) -join " + "
$colsQtySal = ($mesesAcum | ForEach-Object { "COALESCE(existencia_sal_$_,0)" }) -join " + "
$colsCant   = "(COALESCE(existencia_ent_ini,0) + $colsQtyEnt) - (COALESCE(existencia_sal_ini,0) + $colsQtySal)"
$colsCpNum  = "SUM($colsValor)"
$colsCpDen  = "SUM($colsCant)"

# ─── CP Global por insumo (todos los almacenes) ─────────────────────────────
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Calculando costo promedio global por insumo..."
$sqlCPG = "SELECT insumo, RTRIM(LTRIM(cc)) AS cc, SUM($colsValor) AS sum_val, SUM($colsCant) AS sum_qty FROM DBA.si_acumula_almacen WHERE ano = $ano GROUP BY insumo, cc"
$cpGlobal = @{}
QSybase($sqlCPG) | ForEach-Object {
    $sv = if ($_.sum_val) { [double]$_.sum_val } else { 0.0 }
    $sq = if ($_.sum_qty) { [double]$_.sum_qty } else { 0.0 }
    $ccK = ($_.cc -replace '^\s+|\s+$','')
    if ($sq -gt 0) { $cpGlobal["$($_.insumo)|$ccK"] = $sv / $sq }
}
Write-Host "  $($cpGlobal.Count) combos insumo+cc con cp_global"

# Fallback: si cp negativo (si_acumula corrupto), usar ultima salida TM>=50
# Usa conexion separada para evitar quirk del driver ODBC Sybase post-GROUP BY
$negativeCPs = @($cpGlobal.GetEnumerator() | Where-Object { $_.Value -lt 0 })
if ($negativeCPs.Count -gt 0) {
    Write-Host "  $($negativeCPs.Count) combos con cp negativo, buscando fallback en movimientos..."
    $conn2 = New-Object System.Data.Odbc.OdbcConnection("DSN=$DSN;UID=$Usuario;PWD=$Password")
    try { $conn2.Open() } catch { $conn2 = $null; Write-Host "  Aviso: no se pudo abrir conn2 para fallback" }
    if ($conn2) {
        foreach ($kv in $negativeCPs) {
            $insId = ([string]$kv.Key -split '\|')[0]
            try {
                $cmd2 = $conn2.CreateCommand()
                $cmd2.CommandText = "SELECT MAX(m.numero) AS max_num FROM DBA.si_movimientos m JOIN DBA.si_movimientos_det d ON m.numero=d.numero AND m.almacen=d.almacen AND m.tipo_mov=d.tipo_mov WHERE m.tipo_mov >= 50 AND m.estatus='A' AND d.insumo=$insId AND d.cantidad > 0"
                $r2 = $cmd2.ExecuteReader()
                $maxNum = $null
                if ($r2.Read() -and -not $r2.IsDBNull(0)) { $maxNum = [int]$r2.GetValue(0) }
                $r2.Close()
                if ($null -ne $maxNum) {
                    $cmd3 = $conn2.CreateCommand()
                    $cmd3.CommandText = "SELECT SUM(importe) AS imp, SUM(cantidad) AS qty_fb FROM DBA.si_movimientos_det WHERE numero=$maxNum AND insumo=$insId"
                    $r3 = $cmd3.ExecuteReader()
                    if ($r3.Read() -and -not $r3.IsDBNull(0) -and -not $r3.IsDBNull(1)) {
                        $fbImp = [double]$r3.GetValue(0)
                        $fbQty = [double]$r3.GetValue(1)
                        if ($fbQty -gt 0) {
                            $cpFB = $fbImp / $fbQty
                            if ($cpFB -gt 0) {
                                $cpGlobal[$kv.Key] = $cpFB
                                Write-Host "  Fallback OK: insumo=$insId cp=$cpFB"
                            }
                        }
                    }
                    $r3.Close()
                }
            } catch { Write-Host "  Aviso fallback insumo=$insId : $_" }
        }
        $conn2.Close()
    }
}

# ─── Valores por insumo ──────────────────────────────────────────────────────
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Consultando valores e insumos..."
$sqlV = @"
SELECT a.almacen, a.cc, a.insumo,
  COALESCE(ins.descripcion, '') AS descripcion,
  COALESCE(ins.unidad, '') AS unidad,
  COALESCE(cc.descripcion, '') AS cc_nombre,
  ($colsCant)  AS cantidad,
  COALESCE(cc.num_region, 0) AS num_region
FROM DBA.si_acumula_almacen a
LEFT JOIN DBA.insumos ins ON a.insumo = ins.insumo
LEFT JOIN DBA.CC cc ON RTRIM(LTRIM(a.cc)) = RTRIM(LTRIM(cc.cc))
WHERE a.ano = $ano AND a.almacen IN ($alm_list)
  AND ($colsCant)  > 0
"@
$valores = @{}
QSybase($sqlV) | ForEach-Object {
    $ins = [int]$_.insumo
    $qty = [math]::Round([double]$_.cantidad, 4)
    $ccK = ($_.cc -replace '^\s+|\s+$','')
    $cp  = if ($cpGlobal.ContainsKey("$ins|$ccK")) { $cpGlobal["$ins|$ccK"] } else { 0.0 }
    $val = [math]::Round($qty * $cp, 2)
    if ($val -gt 0) {
        $key = "$($_.almacen)|$($_.cc)|$($_.insumo)"
        $valores[$key] = @{
            almacen     = [int]$_.almacen
            cc          = ($_.cc -replace '^\s+|\s+$','')
            cc_nombre   = [string]$_.cc_nombre
            insumo      = $ins
            descripcion = [string]$_.descripcion
            unidad      = [string]$_.unidad
            valor       = $val
            cantidad    = $qty
            num_region  = [int]$_.num_region
        }
    }
}
Write-Host "  $($valores.Count) insumos con valor > 0"

# ─── Última fecha de movimiento ──────────────────────────────────────────────
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Consultando últimos movimientos..."
$sqlMov = @"
SELECT d.almacen, d.insumo, MAX(m.fecha) as ultima
FROM DBA.si_movimientos m
JOIN DBA.si_movimientos_det d ON m.numero = d.numero AND m.almacen = d.almacen
WHERE m.estatus = 'A' AND m.almacen IN ($alm_list)
GROUP BY d.almacen, d.insumo
"@
$ultMov = @{}
QSybase($sqlMov) | ForEach-Object {
    $ultMov["$($_.almacen)|$($_.insumo)"] = if ($_.ultima) { [datetime]$_.ultima } else { $null }
}

# ─── Sobrante de Obra (tipo_mov=2 → almacén general 1) ──────────────────────
$sobrante_general = 0
if ($alm_list -match '(^|,)\s*1\s*(,|$)') {
    Write-Host "[$(Get-Date -f 'HH:mm:ss')] Consultando sobrante de obra (tipo_mov=2 -> alm.1)..."
    try {
        $sqlSob = @"
SELECT COALESCE(SUM(m.total), 0) AS sobrante
FROM DBA.si_movimientos m
WHERE m.tipo_mov = 2
  AND m.almacen  = 1
  AND m.estatus  = 'A'
  AND m.ano      = $ano
"@
        $sobRows = QSybase($sqlSob)
        if ($sobRows -and $sobRows.Count -gt 0 -and $null -ne $sobRows[0].sobrante) {
            $sobrante_general = [math]::Round([double]$sobRows[0].sobrante, 2)
        }
        Write-Host "  Sobrante de obra: $($sobrante_general.ToString('N2'))"
    } catch {
        Write-Host "  Aviso: no se pudo calcular sobrante: $_" -ForegroundColor Yellow
    }
}

$conn.Close()

# ─── Clasificar y construir resultado ───────────────────────────────────────
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Clasificando insumos..."
$result = @()
foreach ($kv in $valores.GetEnumerator()) {
    $d   = $kv.Value
    $ult = $ultMov["$($d.almacen)|$($d.insumo)"]

    $ultStr = $null
    if ($null -eq $ult) {
        $cat = "obsoleto"
    } else {
        $ultStr = $ult.ToString("yyyy-MM-dd")
        $dias   = ($hoy - $ult).Days
        if    ($dias -lt 182) { $cat = "normal"   }
        elseif($dias -lt 365) { $cat = "lento"    }
        else                  { $cat = "obsoleto" }
    }

    $result += @{
        almacen           = $d.almacen
        cc                = $d.cc
        cc_nombre         = $d.cc_nombre
        insumo            = $d.insumo
        descripcion       = $d.descripcion
        unidad            = $d.unidad
        cantidad          = $d.cantidad
        valor             = $d.valor
        categoria         = $cat
        ultimo_movimiento = $ultStr
        num_region        = $d.num_region
    }
}
Write-Host "  $($result.Count) insumos clasificados"

# ─── Escribir JSON de salida ─────────────────────────────────────────────────
$output = @{
    insumos           = $result
    sobrante_general  = $sobrante_general
    fecha_captura     = (Get-Date -f "yyyy-MM-dd HH:mm:ss")
    almacenes_captura = $alm_list
}
$output | ConvertTo-Json -Depth 10 -Compress | Out-File -FilePath $OutFile -Encoding utf8 -Force

$elapsed = [math]::Round(((Get-Date) - (Get-Date "$(Get-Date -f 'yyyy-MM-dd') 00:00:00")).TotalSeconds, 1)
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Captura completa → $OutFile ($($result.Count) insumos)"
