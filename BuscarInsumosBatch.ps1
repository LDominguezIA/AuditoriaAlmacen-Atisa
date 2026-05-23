param([string]$Folios)

$OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$folioList = ($Folios -split ",") |
    ForEach-Object { $_.Trim() } |
    Where-Object { $_ -match '^OT\d+[A-Za-z]?$' }

if ($folioList.Count -eq 0) { '{}' | Write-Output; exit 0 }

$cs  = "DSN=EK_ADM43_11;UID=user_read;PWD=lectura"
$pct = [char]37; $q = [char]39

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

# Buscar en los ultimos 36 meses para cubrir toda la historia del OT,
# sin importar el periodo seleccionado en el reporte cruce EK
$fechaLim    = (Get-Date).AddMonths(-36).ToString("yyyy-MM-dd")
$likeClauses = ($folioList | ForEach-Object { "comentarios LIKE $q${pct}${_}${pct}$q" }) -join " OR "

# Paso 1 — movimientos que coincidan con los folios (conexion propia)
$movs = RunQuery "SELECT numero, almacen, tipo_mov, comentarios FROM DBA.si_movimientos WHERE ($likeClauses) AND fecha >= $q$fechaLim$q"

if ($movs.Count -eq 0) { '{}' | Write-Output; exit 0 }

# Mapear clave -> folio, evitar duplicados
$rx       = [regex] 'OT\d+[A-Za-z]?'
$movByKey = @{}
$movObjs  = [System.Collections.Generic.List[PSObject]]::new()

foreach ($mov in $movs) {
    $com = if ($mov.comentarios) { "$($mov.comentarios)".Trim() } else { "" }
    $m   = $rx.Match($com)
    if (-not $m.Success) { continue }
    $folio = $m.Value
    if ($folioList -notcontains $folio) { continue }
    $key = "$($mov.almacen)-$($mov.tipo_mov)-$($mov.numero)"
    if ($movByKey.ContainsKey($key)) { continue }
    $movByKey[$key] = $folio
    $movObjs.Add([PSCustomObject]@{ almacen=$mov.almacen; tipo_mov=$mov.tipo_mov; numero=$mov.numero })
}

if ($movObjs.Count -eq 0) { '{}' | Write-Output; exit 0 }

# Paso 2 — detalles en lotes de 150
# @() convierte el Generic.List a array nativo para que el slicing con rango funcione en PS 5.1
$arr    = @($movObjs)
$result = @{}

for ($i = 0; $i -lt $arr.Count; $i += 150) {
    $end       = [Math]::Min($i + 149, $arr.Count - 1)
    $chunk     = $arr[$i..$end]
    $orClauses = ($chunk | ForEach-Object {
        "(almacen=$($_.almacen) AND tipo_mov=$($_.tipo_mov) AND numero=$($_.numero))"
    }) -join " OR "

    $dets = RunQuery "SELECT almacen, tipo_mov, numero, insumo, cantidad FROM DBA.si_movimientos_det WHERE $orClauses"

    foreach ($det in $dets) {
        $key  = "$($det.almacen)-$($det.tipo_mov)-$($det.numero)"
        if (-not $movByKey.ContainsKey($key)) { continue }
        $folio = $movByKey[$key]
        $code  = if ($det.insumo)   { "$($det.insumo)".Trim() }   else { "" }
        $qty   = if ($det.cantidad) { [double]"$($det.cantidad)" } else { 0.0 }
        if (-not $code) { continue }
        if (-not $result.ContainsKey($folio))      { $result[$folio] = @{} }
        if ($result[$folio].ContainsKey($code)) { $result[$folio][$code] += $qty }
        else                                    { $result[$folio][$code]  = $qty }
    }
}

if ($result.Count -eq 0) { '{}' | Write-Output; exit 0 }
$result | ConvertTo-Json -Compress -Depth 3
