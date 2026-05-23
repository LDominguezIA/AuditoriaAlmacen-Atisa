# RefrescarDatos.ps1
# Consulta Sybase (DSN 32-bit) y escribe resultados en almacenes.db (SQLite)
# Ejecutar con PowerShell 32-bit: C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe
# Programar como tarea cada 30-60 minutos

param(
    [string]$DSN      = "EK_ADM43_11",
    [string]$Usuario  = "user_read",
    [string]$Password = "lectura",
    [string]$DBPath   = "$PSScriptRoot\almacenes.db"
)

Set-Location $PSScriptRoot

$startTime = Get-Date
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Iniciando refresco de datos..."

# ─── Conexión Sybase ────────────────────────────────────────────────────────
$conn = New-Object System.Data.Odbc.OdbcConnection("DSN=$DSN;UID=$Usuario;PWD=$Password")
try { $conn.Open() }
catch {
    Write-Host "ERROR conectando a Sybase: $_" -ForegroundColor Red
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

# ─── Conexión SQLite (via ADO.NET, System.Data.SQLite) ─────────────────────
# Si no tienes System.Data.SQLite, el script escribe un JSON intermedio
# que app.py importa. Detectamos automáticamente.

$useSQLite = $false
try {
    Add-Type -Path "$PSScriptRoot\System.Data.SQLite.dll" -ErrorAction Stop
    $useSQLite = $true
} catch {}

# Fallback: escribir JSON a archivo, app.py lo lee al iniciar
$jsonPath = "$PSScriptRoot\cache_datos.json"
$cache = @{}

# ─── Parámetros de fecha ────────────────────────────────────────────────────
$hoy   = Get-Date
$ano   = $hoy.Year
$mes   = $hoy.Month

$meses = @("ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic")
$mesesAcum = $meses[0..($mes-1)]

$colsEnt = ($mesesAcum | ForEach-Object { "COALESCE(importe_ent_$_,0)" }) -join " + "
$colsSal = ($mesesAcum | ForEach-Object { "COALESCE(importe_sal_$_,0)" }) -join " + "
$colsValor = "(COALESCE(importe_ent_ini,0) + $colsEnt) - (COALESCE(importe_sal_ini,0) + $colsSal)"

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

# ─── 1. Catálogo de almacenes ───────────────────────────────────────────────
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Leyendo catálogo de almacenes..."
$almacenes = QSybase("SELECT almacen, descripcion, cc FROM DBA.si_almacen ORDER BY almacen") |
    ForEach-Object { @{ almacen=[int]$_.almacen; descripcion=$_.descripcion; cc=($_.cc -replace '^\s+|\s+$','') } }
$cache["almacenes"] = $almacenes
Write-Host "  $($almacenes.Count) almacenes"

# ─── 1b. CCs activos (st_ppto <> 'T') ─────────────────────────────────────
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Leyendo CCs activos (st_ppto <> 'T')..."
try {
    $sqlCCsActivos = @"
SELECT DISTINCT a.almacen, alm.descripcion as alm_desc,
       RTRIM(LTRIM(a.cc)) as cc,
       COALESCE(cc.descripcion, '') as cc_nombre,
       COALESCE(cc.num_region, 0) as num_region,
       COALESCE(reg.descripcion, 'DEFAULT') as region
FROM DBA.si_acumula_almacen a
JOIN DBA.si_almacen alm ON a.almacen = alm.almacen
LEFT JOIN DBA.CC cc ON RTRIM(LTRIM(a.cc)) = RTRIM(LTRIM(cc.cc))
LEFT JOIN DBA.so_region reg ON cc.num_region = reg.num_region
WHERE a.ano = $ano
  AND (cc.st_ppto IS NULL OR cc.st_ppto <> 'T')
ORDER BY alm.descripcion, a.cc
"@
    $ccsActivos = QSybase($sqlCCsActivos) | ForEach-Object {
        @{
            almacen    = [int]$_.almacen
            alm_desc   = [string]$_.alm_desc
            cc         = ($_.cc -replace '^\s+|\s+$','')
            cc_nombre  = if ($_.cc_nombre) { [string]$_.cc_nombre } else { "" }
            num_region = if ($null -ne $_.num_region) { [int]$_.num_region } else { 0 }
            region     = if ($_.region) { [string]$_.region } else { "DEFAULT" }
        }
    }
    $cache["ccs_activos"] = $ccsActivos
    Write-Host "  $($ccsActivos.Count) CC-almacén activos"
} catch {
    Write-Host "  Aviso: no se pudo obtener ccs_activos: $_" -ForegroundColor Yellow
    $cache["ccs_activos"] = @()
}

# ─── 2. Función de clasificación por antigüedad ─────────────────────────────
function ClasificarInventario($ids, $conSobrante) {
    $alm_list = $ids -join ","

    # Valor calculado como cantidad × cp_global por insumo
    $sqlValor = @"
SELECT almacen, cc, insumo,
  ($colsCant) AS cantidad
FROM DBA.si_acumula_almacen
WHERE ano = $ano AND almacen IN ($alm_list)
  AND ($colsCant) > 0
"@
    $valores = @{}
    QSybase($sqlValor) | ForEach-Object {
        $ins = [int]$_.insumo
        $qty = [double]$_.cantidad
        $ccK = ($_.cc -replace '^\s+|\s+$','')
        $cp  = if ($cpGlobal.ContainsKey("$ins|$ccK")) { $cpGlobal["$ins|$ccK"] } else { 0.0 }
        $v   = $qty * $cp
        if ($v -gt 0) {
            $key = "$($_.almacen)|$($_.cc)|$($_.insumo)"
            $valores[$key] = @{ alm=[int]$_.almacen; insumo=$ins; valor=$v }
        }
    }

    # Última fecha de movimiento por (almacen, insumo)
    $sqlMov = @"
SELECT d.almacen, d.insumo, MAX(m.fecha) as ultima
FROM DBA.si_movimientos m
JOIN DBA.si_movimientos_det d ON m.numero = d.numero AND m.almacen = d.almacen
WHERE m.estatus = 'A' AND m.almacen IN ($alm_list)
GROUP BY d.almacen, d.insumo
"@
    $ultMov = @{}
    QSybase($sqlMov) | ForEach-Object {
        $key = "$($_.almacen)|$($_.insumo)"
        $ultMov[$key] = if ($_.ultima) { [datetime]$_.ultima } else { $null }
    }

    # Sobrante de obra (entradas por traspaso TM=2 en almacen general)
    $sobrante = 0.0
    if ($conSobrante) {
        $sqlSob = @"
SELECT SUM(d.importe)
FROM DBA.si_movimientos m
JOIN DBA.si_movimientos_det d ON m.numero = d.numero AND m.almacen = d.almacen
WHERE m.almacen = 1 AND m.tipo_mov = 2 AND m.estatus = 'A'
  AND YEAR(m.fecha) = $ano AND MONTH(m.fecha) <= $mes
"@
        $r = QSybase($sqlSob)
        if ($r.Count -gt 0 -and $r[0].Values.Count -gt 0) {
            $v = ($r[0].Values | Select-Object -First 1)
            $sobrante = if ($v) { [double]$v } else { 0 }
        }
    }

    # Clasificar
    $movNorm = 0.0; $lento = 0.0; $obsoleto = 0.0
    foreach ($kv in $valores.GetEnumerator()) {
        $alm    = $kv.Value.alm
        $insumo = $kv.Value.insumo
        $valor  = $kv.Value.valor
        $keyMov = "$alm|$insumo"
        $ult    = $ultMov[$keyMov]
        if ($null -eq $ult) {
            $obsoleto += $valor
        } else {
            $dias = ($hoy - $ult).Days
            if ($dias -lt 182)     { $movNorm += $valor }
            elseif ($dias -lt 365) { $lento   += $valor }
            else                   { $obsoleto += $valor }
        }
    }

    $total = $movNorm + $lento + $obsoleto
    $pct   = { param($v) if ($total -gt 0) { [math]::Round($v/$total*100,2) } else { 0 } }

    return @{
        mov_normal   = [math]::Round($movNorm, 2)
        lento        = [math]::Round($lento,   2)
        obsoleto     = [math]::Round($obsoleto, 2)
        sobrante     = [math]::Round($sobrante, 2)
        total        = [math]::Round($total,    2)
        pct_normal   = (& $pct $movNorm)
        pct_lento    = (& $pct $lento)
        pct_obsoleto = (& $pct $obsoleto)
        pct_sobrante = if ($total -gt 0) { [math]::Round($sobrante/$total*100,2) } else { 0 }
        ultima_actualizacion = (Get-Date -f "yyyy-MM-dd HH:mm:ss")
    }
}

# ─── 3. Almacén General ─────────────────────────────────────────────────────
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Calculando Almacén General..."
$cache["inventario_general"] = ClasificarInventario @(1) $true
Write-Host "  Total: $($cache['inventario_general'].total)"

# ─── 4. Maquinaria / Refacciones ────────────────────────────────────────────
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Calculando Maquinaria/Refacciones..."
$cache["inventario_maquinaria"] = ClasificarInventario @(200,368,378) $false
Write-Host "  Total: $($cache['inventario_maquinaria'].total)"

# ─── 5. Almacenes de Obras ──────────────────────────────────────────────────
Write-Host "[$(Get-Date -f 'HH:mm:ss')] Calculando Almacenes de Obras..."
$excl = "1,200,368,378"
$sqlObras = @"
SELECT a.almacen, alm.descripcion, a.cc, a.insumo,
       ($colsCant) as cantidad,
       COALESCE(cc.num_region, 0) as num_region,
       COALESCE(reg.descripcion, 'DEFAULT') as region,
       COALESCE(cc.descripcion, '') as cc_nombre
FROM DBA.si_acumula_almacen a
JOIN DBA.si_almacen alm ON a.almacen = alm.almacen
LEFT JOIN DBA.CC cc ON RTRIM(LTRIM(a.cc)) = RTRIM(LTRIM(cc.cc))
LEFT JOIN DBA.so_region reg ON cc.num_region = reg.num_region
WHERE a.ano = $ano AND a.almacen NOT IN ($excl)
  AND ($colsCant) > 0
ORDER BY alm.descripcion
"@
$obrasMap = @{}
QSybase($sqlObras) | ForEach-Object {
    $ins = [int]$_.insumo
    $qty = [double]$_.cantidad
    $ccK = ($_.cc -replace '^\s+|\s+$','')
    $cp  = if ($cpGlobal.ContainsKey("$ins|$ccK")) { $cpGlobal["$ins|$ccK"] } else { 0.0 }
    $val = $qty * $cp
    $key = "$($_.almacen)|$($_.cc)"
    if (-not $obrasMap.ContainsKey($key)) {
        $obrasMap[$key] = @{
            almacen     = [int]$_.almacen
            descripcion = [string]$_.descripcion
            cc          = ($_.cc -replace '^\s+|\s+$','')
            cc_nombre   = if ($_.cc_nombre) { [string]$_.cc_nombre } else { "" }
            valor_ek    = 0.0
            num_region  = if ($null -ne $_.num_region) { [int]$_.num_region } else { 0 }
            region      = if ($_.region) { [string]$_.region } else { "DEFAULT" }
        }
    }
    $obrasMap[$key].valor_ek += $val
}
$obras = $obrasMap.Values | Where-Object { $_.valor_ek -gt 0 } | ForEach-Object {
    @{
        almacen           = $_.almacen
        descripcion       = $_.descripcion
        cc                = $_.cc
        cc_nombre         = $_.cc_nombre
        valor_ek          = [math]::Round($_.valor_ek, 2)
        num_region        = $_.num_region
        region            = $_.region
        num_auditados     = 0
        valor_ek_auditado = 0
        valor_fisico      = 0
        estatus           = "pendiente"
    }
} | Sort-Object { $_.descripcion }
$cache["obras"] = $obras
Write-Host "  $($obras.Count) almacenes con saldo"

# ─── 6. Detalle por insumo (para Top 20 y filtros) ──────────────────────────
function BuildDetalle($ids) {
    $alm_list = $ids -join ","

    # Valor calculado como cantidad × cp_global por insumo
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
  AND ($colsCant) > 0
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

    # Última fecha de movimiento por (almacen, insumo)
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

    $result = @()
    foreach ($kv in $valores.GetEnumerator()) {
        $d   = $kv.Value
        $ult = $ultMov["$($d.almacen)|$($d.insumo)"]
        if ($null -eq $ult) { $cat = "obsoleto" }
        else {
            $dias = ($hoy - $ult).Days
            if ($dias -lt 182)     { $cat = "normal" }
            elseif ($dias -lt 365) { $cat = "lento" }
            else                   { $cat = "obsoleto" }
        }
        $result += @{
            almacen     = $d.almacen
            cc          = $d.cc
            cc_nombre   = $d.cc_nombre
            insumo      = $d.insumo
            descripcion = $d.descripcion
            unidad      = $d.unidad
            cantidad    = $d.cantidad
            valor       = $d.valor
            categoria   = $cat
            num_region  = $d.num_region
        }
    }
    return $result
}

Write-Host "[$(Get-Date -f 'HH:mm:ss')] Calculando detalle maquinaria..."
$cache["detalle_maquinaria"] = BuildDetalle @(200,368,378)
Write-Host "  $($cache['detalle_maquinaria'].Count) insumos"

Write-Host "[$(Get-Date -f 'HH:mm:ss')] Calculando detalle general..."
$cache["detalle_general"] = BuildDetalle @(1)
Write-Host "  $($cache['detalle_general'].Count) insumos"

# ─── 7. Guardar en SQLite o JSON ────────────────────────────────────────────
$conn.Close()

# Siempre guardar JSON (usado como fallback y para compatibilidad)
$cache | ConvertTo-Json -Depth 10 -Compress | Out-File -FilePath $jsonPath -Encoding utf8 -Force
Write-Host "[$(Get-Date -f 'HH:mm:ss')] JSON guardado en $jsonPath"

# Si hay SQLite disponible, escribir directamente
if ($useSQLite) {
    $dbConn = New-Object System.Data.SQLite.SQLiteConnection("Data Source=$DBPath;Version=3;")
    $dbConn.Open()
    foreach ($kv in $cache.GetEnumerator()) {
        $json = $kv.Value | ConvertTo-Json -Depth 10 -Compress
        $cmd = $dbConn.CreateCommand()
        $cmd.CommandText = @"
INSERT INTO cache (clave, valor_json, actualizado) VALUES (@c,@v,@a)
ON CONFLICT(clave) DO UPDATE SET valor_json=excluded.valor_json, actualizado=excluded.actualizado
"@
        $cmd.Parameters.AddWithValue("@c", $kv.Key) | Out-Null
        $cmd.Parameters.AddWithValue("@v", $json) | Out-Null
        $cmd.Parameters.AddWithValue("@a", (Get-Date -f "yyyy-MM-dd HH:mm:ss")) | Out-Null
        $cmd.ExecuteNonQuery() | Out-Null
    }
    $dbConn.Close()
    Write-Host "[$(Get-Date -f 'HH:mm:ss')] SQLite actualizado"
}

$elapsed = ((Get-Date) - $startTime).TotalSeconds
Write-Host ""
Write-Host "======================================" -ForegroundColor Green
Write-Host "  Refresco completado en $([math]::Round($elapsed,1))s" -ForegroundColor Green
Write-Host "======================================" -ForegroundColor Green
