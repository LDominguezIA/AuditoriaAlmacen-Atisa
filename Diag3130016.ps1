# Diag3130016.ps1 — Diagnóstico de costo_prom para insumo 3130016
# Ejecutar con PS 32-bit: C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe -File C:\DashboardAlmacenes\Diag3130016.ps1

$conn = New-Object System.Data.Odbc.OdbcConnection("DSN=EK_ADM43_11;UID=user_read;PWD=lectura")
$conn.Open()

function Q($sql) {
    $cmd = $conn.CreateCommand(); $cmd.CommandText = $sql
    $r = $cmd.ExecuteReader(); $rows = @()
    while ($r.Read()) {
        $row = @{}
        for ($i=0;$i -lt $r.FieldCount;$i++) { $row[$r.GetName($i)] = if($r.IsDBNull($i)){$null}else{$r.GetValue($i)} }
        $rows += $row
    }; $r.Close(); return $rows
}

$ano = (Get-Date).Year
$mes = (Get-Date).Month
$meses = @("ene","feb","mar","abr","may","jun","jul","ago","sep","oct","nov","dic")
$mesesAcum = $meses[0..($mes-1)]

$colsEnt    = ($mesesAcum | % { "COALESCE(importe_ent_$_,0)" }) -join " + "
$colsSal    = ($mesesAcum | % { "COALESCE(importe_sal_$_,0)" }) -join " + "
$colsValor  = "(COALESCE(importe_ent_ini,0) + $colsEnt) - (COALESCE(importe_sal_ini,0) + $colsSal)"
$colsQtyEnt = ($mesesAcum | % { "COALESCE(existencia_ent_$_,0)" }) -join " + "
$colsQtySal = ($mesesAcum | % { "COALESCE(existencia_sal_$_,0)" }) -join " + "
$colsCant   = "(COALESCE(existencia_ent_ini,0) + $colsQtyEnt) - (COALESCE(existencia_sal_ini,0) + $colsQtySal)"

Write-Host "=== Insumo 3130016: detalle por almacen (ano=$ano) ==="
$sql = @"
SELECT a.almacen, alm.descripcion,
  ($colsCant) AS qty,
  ($colsValor) AS valor_acum
FROM DBA.si_acumula_almacen a
JOIN DBA.si_almacen alm ON a.almacen = alm.almacen
WHERE a.ano = $ano AND a.insumo = 3130016
ORDER BY a.almacen
"@
$rows = Q($sql)
$rows | ForEach-Object {
    Write-Host ("  Alm {0,4} {1,-30} qty={2,10:N4}  valor={3,14:N2}" -f $_.almacen, $_.descripcion, [double]$_.qty, [double]$_.valor_acum)
}
$sumQty   = ($rows | Measure-Object { [double]$_.qty }   -Sum).Sum
$sumValor = ($rows | Measure-Object { [double]$_.valor_acum } -Sum).Sum
Write-Host ""
Write-Host ("  TOTAL todos almacenes: qty={0:N4}  valor={1:N2}" -f $sumQty, $sumValor)
if ($sumQty -ne 0) {
    Write-Host ("  Costo prom formula actual (SUM val / SUM qty): {0:N6}" -f ($sumValor / $sumQty))
}

Write-Host ""
Write-Host "=== Solo almacenes con qty > 0 ==="
$rowsPos = $rows | Where-Object { [double]$_.qty -gt 0 }
$sumQtyPos   = ($rowsPos | Measure-Object { [double]$_.qty }   -Sum).Sum
$sumValorPos = ($rowsPos | Measure-Object { [double]$_.valor_acum } -Sum).Sum
$rowsPos | ForEach-Object {
    Write-Host ("  Alm {0,4} {1,-30} qty={2,10:N4}  valor={3,14:N2}" -f $_.almacen, $_.descripcion, [double]$_.qty, [double]$_.valor_acum)
}
Write-Host ("  TOTAL qty>0: qty={0:N4}  valor={1:N2}" -f $sumQtyPos, $sumValorPos)
if ($sumQtyPos -ne 0) {
    Write-Host ("  Costo prom solo qty>0: {0:N6}" -f ($sumValorPos / $sumQtyPos))
}

Write-Host ""
Write-Host "=== Enkontrol esperado: qty=4 importe=26922.1385 costo_prom=6730.534625 ==="

$conn.Close()
