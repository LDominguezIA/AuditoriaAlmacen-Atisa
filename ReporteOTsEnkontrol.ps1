param([int]$Meses = 12)

$cs = "DSN=EK_ADM43_11;UID=user_read;PWD=lectura"
$c  = New-Object System.Data.Odbc.OdbcConnection($cs)
try { $c.Open() } catch { ('{"error":"' + $_.Exception.Message + '"}') | Write-Output; exit 1 }

$cmd      = $c.CreateCommand()
$pct      = [char]37; $q = [char]39
$fechaLim = (Get-Date).AddMonths(-$Meses).ToString("yyyy-MM-dd")

$cmd.CommandText = "SELECT comentarios, COUNT(*) as n_movs, SUM(total) as total_ek, " +
    "MIN(fecha) as fecha_primera, MAX(fecha) as fecha_ultima, MIN(almacen) as alm " +
    "FROM DBA.si_movimientos " +
    "WHERE comentarios LIKE $q${pct}OT$pct$q AND fecha >= $q$fechaLim$q " +
    "GROUP BY comentarios ORDER BY MAX(fecha) DESC"

$r       = $cmd.ExecuteReader()
$grouped = @{}

while ($r.Read()) {
    $com = $r['comentarios'].ToString().Trim()
    $m   = [regex]::Match($com, 'OT\d+[A-Za-z]?')
    if (-not $m.Success) { continue }

    $folio = $m.Value
    $n     = [int]$r['n_movs'].ToString()
    $tot   = if ($r['total_ek'] -is [DBNull]) { 0.0 } else { [double]$r['total_ek'].ToString() }
    $alm   = $r['alm'].ToString()
    $f1r   = $r['fecha_primera']
    $f2r   = $r['fecha_ultima']
    $f1    = if ($f1r -is [DBNull]) { "" } else { ([DateTime]$f1r).ToString("yyyy-MM-dd") }
    $f2    = if ($f2r -is [DBNull]) { "" } else { ([DateTime]$f2r).ToString("yyyy-MM-dd") }

    if (-not $grouped.ContainsKey($folio)) {
        $grouped[$folio] = @{
            folio         = $folio
            n_movs        = 0
            total_ek      = 0.0
            fecha_primera = $f1
            fecha_ultima  = $f2
            alms          = [System.Collections.Generic.HashSet[string]]::new()
        }
    }
    $e = $grouped[$folio]
    $e.n_movs   += $n
    $e.total_ek += $tot
    if ($f1 -and ($e.fecha_primera -eq "" -or $f1 -lt $e.fecha_primera)) { $e.fecha_primera = $f1 }
    if ($f2 -and $f2 -gt $e.fecha_ultima) { $e.fecha_ultima = $f2 }
    if ($alm) { [void]$e.alms.Add($alm) }
}
$r.Close(); $c.Close()

if ($grouped.Count -eq 0) { '[]' | Write-Output; exit 0 }

$arr = @($grouped.Values | ForEach-Object {
    [PSCustomObject]@{
        folio         = $_.folio
        n_movs        = $_.n_movs
        total_ek      = [Math]::Round($_.total_ek, 2)
        fecha_primera = $_.fecha_primera
        fecha_ultima  = $_.fecha_ultima
        almacenes     = ($_.alms | Sort-Object) -join ","
    }
} | Sort-Object fecha_ultima -Descending)

if     ($arr.Count -eq 1) { ('[' + ($arr[0] | ConvertTo-Json -Compress) + ']') | Write-Output }
else                       { ($arr | ConvertTo-Json -Compress) | Write-Output }
