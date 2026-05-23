param([string]$Folio)

if ($Folio -notmatch '^OT\d+[A-Za-z]?$') {
    '{"error":"Folio invalido"}' | Write-Output; exit 1
}

$cs = "DSN=EK_ADM43_11;UID=user_read;PWD=lectura"

function RunQuery($sql) {
    $c = New-Object System.Data.Odbc.OdbcConnection($cs)
    try { $c.Open() } catch { throw $_.Exception.Message }
    $cmd = $c.CreateCommand(); $cmd.CommandText = $sql
    $r   = $cmd.ExecuteReader()
    $out = [System.Collections.Generic.List[hashtable]]::new()
    while ($r.Read()) {
        $row = @{}
        for ($i = 0; $i -lt $r.FieldCount; $i++) {
            $row[$r.GetName($i)] = if ($r[$i] -is [DBNull]) { $null } else { $r[$i] }
        }
        $out.Add($row)
    }
    $r.Close(); $c.Close()
    return $out
}

$pct = [char]37; $q = [char]39

# 1. Cabeceras de movimientos
$movs = RunQuery "SELECT numero, almacen, tipo_mov, fecha, total, comentarios FROM DBA.si_movimientos WHERE comentarios LIKE $q${pct}$Folio$pct$q ORDER BY fecha DESC"

if ($movs.Count -eq 0) { '[]' | Write-Output; exit 0 }

# 2. Detalle de cada movimiento (una conexión separada por tabla — quirk ODBC)
$orClauses = ($movs | ForEach-Object {
    "(almacen=$($_.almacen) AND tipo_mov=$($_.tipo_mov) AND numero=$($_.numero))"
}) -join " OR "

$dets = RunQuery "SELECT almacen, tipo_mov, numero, partida, insumo, cantidad, precio, importe FROM DBA.si_movimientos_det WHERE $orClauses ORDER BY numero, partida"

# 3. Descripciones de insumos
$descMap = @{}
$insIds  = @($dets | Where-Object { $_.insumo } | ForEach-Object { $_.insumo } | Sort-Object | Get-Unique)
if ($insIds.Count -gt 0) {
    $ids   = ($insIds | ForEach-Object { "$q$_$q" }) -join ","
    $descs = RunQuery "SELECT insumo, descripcion, unidad FROM DBA.insumos WHERE insumo IN ($ids)"
    $descs | ForEach-Object { $descMap["$($_.insumo)"] = $_ }
}

# 4. Agrupar detalle por movimiento
$detByMov = @{}
foreach ($d in $dets) {
    $key = "$($d.almacen)-$($d.tipo_mov)-$($d.numero)"
    if (-not $detByMov.ContainsKey($key)) { $detByMov[$key] = [System.Collections.Generic.List[PSObject]]::new() }
    $ins  = "$($d.insumo)"
    $desc = if ($descMap.ContainsKey($ins)) { $descMap[$ins] } else { $null }
    $detByMov[$key].Add([PSCustomObject]@{
        insumo      = $ins
        descripcion = if ($desc) { "$($desc.descripcion)" } else { $ins }
        unidad      = if ($desc) { "$($desc.unidad)" }      else { "" }
        cantidad    = [Math]::Round([double]"$($d.cantidad)", 4)
        precio      = if ($d.precio)  { [Math]::Round([double]"$($d.precio)",  4) } else { 0 }
        importe     = if ($d.importe) { [Math]::Round([double]"$($d.importe)", 2) } else { 0 }
    })
}

# 5. Construir resultado final
$arr = @($movs | ForEach-Object {
    $key   = "$($_.almacen)-$($_.tipo_mov)-$($_.numero)"
    $fecha = $_.fecha
    [PSCustomObject]@{
        numero      = "$($_.numero)"
        almacen     = "$($_.almacen)"
        tipo_mov    = "$($_.tipo_mov)"
        fecha       = if ($fecha) { ([DateTime]$fecha).ToString("yyyy-MM-dd") } else { "" }
        total       = if ($_.total) { [Math]::Round([double]"$($_.total)", 2) } else { 0 }
        comentarios = "$($_.comentarios)".Trim()
        insumos     = if ($detByMov.ContainsKey($key)) { @($detByMov[$key]) } else { @() }
    }
})

if     ($arr.Count -eq 0) { '[]' | Write-Output }
elseif ($arr.Count -eq 1) { ('[' + ($arr[0] | ConvertTo-Json -Compress -Depth 5) + ']') | Write-Output }
else                       { ($arr | ConvertTo-Json -Compress -Depth 5) | Write-Output }
