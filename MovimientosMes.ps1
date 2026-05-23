# MovimientosMes.ps1
# Sin -TipoMov : resumen agrupado por tipo_mov
# Con -TipoMov : detalle de movimientos individuales de ese tipo

param(
    [string]$DSN       = "EK_ADM43_11",
    [string]$Usuario   = "user_read",
    [string]$Password  = "lectura",
    [string]$Almacenes = "",
    [int]$Mes          = 0,
    [int]$Ano          = 0,
    [int]$TipoMov      = -1,
    [int]$Numero       = -1,
    [int]$AlmDet       = -1,
    [int]$TipoMovDet   = -1
)

# ── MODO INSUMOS (cuando se pasa -Numero, -AlmDet y -TipoMovDet) ────────────
if ($Numero -ge 0 -and $AlmDet -ge 0 -and $TipoMovDet -ge 0) {

    function RunQuery($connStr, $sql) {
        $c = New-Object System.Data.Odbc.OdbcConnection($connStr)
        try { $c.Open() } catch { Write-Error "Conexion fallida: $_"; exit 1 }
        $cmd = $c.CreateCommand(); $cmd.CommandText = $sql
        $r = $cmd.ExecuteReader(); $out = @()
        while ($r.Read()) {
            $row = @{}
            for ($i = 0; $i -lt $r.FieldCount; $i++) {
                $row[$r.GetName($i)] = if ($r.IsDBNull($i)) { $null } else { $r.GetValue($i) }
            }
            $out += $row
        }
        $r.Close(); $c.Close()
        return $out
    }

    $cs = "DSN=$DSN;UID=$Usuario;PWD=$Password"

    # Paso 1: obtener insumos de si_movimientos_det — conexion independiente, sin si_acumula_almacen
    $detRows = RunQuery $cs @"
SELECT d.insumo, d.cantidad, d.importe
FROM DBA.si_movimientos m
INNER JOIN DBA.si_movimientos_det d
        ON d.numero   = m.numero
       AND d.almacen  = m.almacen
       AND d.tipo_mov = m.tipo_mov
WHERE m.numero   = $Numero
  AND m.almacen  = $AlmDet
  AND m.tipo_mov = $TipoMovDet
ORDER BY d.importe DESC
"@

    # Fallback para entradas por traspaso: si_movimientos_det guarda almacen ORIGEN, no destino.
    # Busca la salida complementaria (tipo_mov >= 50) del mismo numero.
    if ($detRows.Count -eq 0) {
        $detRows = RunQuery $cs @"
SELECT d.insumo, d.cantidad, d.importe
FROM DBA.si_movimientos m_sal
INNER JOIN DBA.si_movimientos_det d
        ON d.numero   = m_sal.numero
       AND d.almacen  = m_sal.almacen
       AND d.tipo_mov = m_sal.tipo_mov
WHERE m_sal.numero   = $Numero
  AND m_sal.tipo_mov >= 50
ORDER BY d.importe DESC
"@
    }

    # Paso 2: obtener descripciones — conexion separada, abierta DESPUES de cerrar la anterior
    $descs = @{}; $units = @{}
    if ($detRows.Count -gt 0) {
        $ids = ($detRows | ForEach-Object { [string]$_.insumo }) -join ","
        $descRows = RunQuery $cs "SELECT insumo, descripcion, unidad FROM DBA.insumos WHERE insumo IN ($ids)"
        foreach ($dr in $descRows) {
            $k = [string]$dr.insumo
            $descs[$k] = if ($null -eq $dr.descripcion) { "" } else { [string]$dr.descripcion }
            $units[$k] = if ($null -eq $dr.unidad)      { "" } else { [string]$dr.unidad }
        }
    }

    # Paso 3: combinar
    $out = @()
    foreach ($row in $detRows) {
        if ($null -ne $row.insumo) {
            $k   = [string]$row.insumo
            $qty = if ($null -eq $row.cantidad) { 0.0 } else { [double]$row.cantidad }
            $imp = if ($null -eq $row.importe)  { 0.0 } else { [double]$row.importe }
            $out += @{
                insumo      = [int]$row.insumo
                descripcion = if ($descs.ContainsKey($k)) { $descs[$k] } else { "" }
                unidad      = if ($units.ContainsKey($k)) { $units[$k] } else { "" }
                cantidad    = [math]::Round($qty, 4)
                precio      = if ($qty -ne 0) { [math]::Round($imp / $qty, 6) } else { 0.0 }
                importe     = [math]::Round($imp, 2)
            }
        }
    }

    @{ insumos=@($out); numero=$Numero; almacen=$AlmDet } | ConvertTo-Json -Depth 4 -Compress
    exit 0
}

if (-not $Almacenes -or $Mes -eq 0 -or $Ano -eq 0) {
    Write-Error "Parametros requeridos: -Almacenes, -Mes, -Ano"; exit 1
}

$conn = New-Object System.Data.Odbc.OdbcConnection("DSN=$DSN;UID=$Usuario;PWD=$Password")
try { $conn.Open() } catch { Write-Error "Conexion fallida: $_"; exit 1 }

function Q($sql) {
    $cmd = $conn.CreateCommand(); $cmd.CommandText = $sql
    $r   = $cmd.ExecuteReader(); $rows = @()
    while ($r.Read()) {
        $row = @{}
        for ($i = 0; $i -lt $r.FieldCount; $i++) {
            $row[$r.GetName($i)] = if ($r.IsDBNull($i)) { $null } else { $r.GetValue($i) }
        }
        $rows += $row
    }; $r.Close(); return $rows
}

$descFallback = @{
    1="Entrada por Compra";       2="Entrada por Traspaso";      3="Entrada por Devolucion";
    4="Entrada por Ajuste";       5="Entrada por Toma Fisica";
    51="Salida por Consumo";      52="Salida por Traspaso";      53="Salida por Devolucion";
    54="Salida por Ajuste";       55="Salida por Toma Fisica"
}

$tiposDesc = @{}
try {
    Q("SELECT tipo_mov, descripcion FROM DBA.si_tipo_mov") | ForEach-Object {
        if ($null -ne $_.tipo_mov) { $tiposDesc[[int]$_.tipo_mov] = [string]$_.descripcion }
    }
} catch {}

# ── MODO DETALLE (cuando se pasa -TipoMov) ─────────────────────────────────
if ($TipoMov -ge 0) {
    $sqlDet = @"
SELECT m.numero,
       CONVERT(VARCHAR(10), m.fecha, 23) AS fecha,
       m.almacen,
       COALESCE(alm.descripcion, '') AS alm_desc,
       m.total
FROM DBA.si_movimientos m
LEFT JOIN DBA.si_almacen alm ON m.almacen = alm.almacen
WHERE m.almacen IN ($Almacenes)
  AND m.tipo_mov = $TipoMov
  AND m.estatus  = 'A'
  AND MONTH(m.fecha) = $Mes
  AND YEAR(m.fecha)  = $Ano
ORDER BY m.numero DESC
"@
    $rows   = Q($sqlDet)
    $result = @()
    foreach ($row in $rows) {
        $total = if ($null -ne $row.total) { [math]::Round([double]$row.total, 2) } else { 0.0 }
        $fecha = if ($null -ne $row.fecha) { [string]$row.fecha } else { "" }
        $result += @{
            numero   = [int]$row.numero
            fecha    = $fecha
            almacen  = [int]$row.almacen
            alm_desc = [string]$row.alm_desc
            total    = $total
        }
    }
    $conn.Close()
    @{ detalle=$result; tipo_mov=$TipoMov; mes=$Mes; ano=$Ano } | ConvertTo-Json -Depth 5 -Compress
    exit 0
}

# ── MODO RESUMEN (sin -TipoMov) ─────────────────────────────────────────────
$sql = @"
SELECT m.tipo_mov,
       SUM(m.total)             AS monto,
       COUNT(DISTINCT m.numero) AS n_movs
FROM DBA.si_movimientos m
WHERE m.almacen IN ($Almacenes)
  AND m.estatus = 'A'
  AND MONTH(m.fecha) = $Mes
  AND YEAR(m.fecha)  = $Ano
GROUP BY m.tipo_mov
ORDER BY m.tipo_mov
"@

$rows  = Q($sql)
$result = @()
foreach ($row in $rows) {
    $tm    = [int]$row.tipo_mov
    $monto = if ($null -ne $row.monto) { [math]::Round([double]$row.monto, 2) } else { 0.0 }
    $desc  = if ($tiposDesc.ContainsKey($tm))        { $tiposDesc[$tm] }
             elseif ($descFallback.ContainsKey($tm)) { $descFallback[$tm] }
             else                                    { "Tipo $tm" }
    $cat   = if ($tm -lt 50) { "Entrada" } else { "Salida" }
    $result += @{ tipo_mov=$tm; descripcion=$desc; categoria=$cat; monto=$monto; n_movs=[int]$row.n_movs }
}

$conn.Close()
@{ movimientos=$result; almacenes=$Almacenes; mes=$Mes; ano=$Ano } | ConvertTo-Json -Depth 5 -Compress
