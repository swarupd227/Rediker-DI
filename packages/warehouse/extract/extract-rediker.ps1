# Extracts the Rediker source into .snapshot/*.csv using the queries in rediker.sql (read-only).
# Windows integrated auth by default (VPN); set RDI_SOURCE_USER / RDI_SOURCE_PASSWORD for a SQL login.
# Usage: pwsh packages/warehouse/extract/extract-rediker.ps1 [-OutDir .snapshot]
param(
  [string]$OutDir = (Join-Path $PSScriptRoot '..\..\..\.snapshot'),
  [string]$Server = ($env:RDI_SOURCE_SERVER ?? '192.168.28.215'),
  [string]$Database = ($env:RDI_SOURCE_DATABASE ?? 'MURTHYSACADEMY_FanthomDemo')
)
$ErrorActionPreference = 'Stop'
$auth = if ($env:RDI_SOURCE_USER) { "User ID=$($env:RDI_SOURCE_USER);Password=$($env:RDI_SOURCE_PASSWORD)" } else { 'Integrated Security=SSPI' }
# ApplicationIntent=ReadOnly is a hint to a replica; the queries themselves only SELECT.
$cs = "Server=$Server;Database=$Database;$auth;Connect Timeout=15;Encrypt=False;ApplicationIntent=ReadOnly"
New-Item -ItemType Directory -Force $OutDir | Out-Null

$text = Get-Content (Join-Path $PSScriptRoot 'rediker.sql') -Raw
$sections = [regex]::Split($text, '(?m)^-- @table ') | Select-Object -Skip 1
$conn = New-Object System.Data.SqlClient.SqlConnection $cs
$conn.Open()
$manifest = [ordered]@{ source = @{ server = $Server; database = $Database }; extractedAt = (Get-Date).ToString('o'); tables = [ordered]@{} }
try {
  foreach ($s in $sections) {
    $name = ($s -split "`n", 2)[0].Trim()
    $sql = ($s -split "`n", 2)[1]
    if ($sql -notmatch '(?is)^\s*(--[^\n]*\n\s*)*(SELECT|WITH)\b') { throw "Section $name is not a single SELECT" }
    $cmd = $conn.CreateCommand(); $cmd.CommandTimeout = 600; $cmd.CommandText = $sql
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $r = $cmd.ExecuteReader()
    $file = Join-Path $OutDir "$name.csv"
    $w = New-Object System.IO.StreamWriter($file, $false, (New-Object System.Text.UTF8Encoding($false)))
    $cols = 0..($r.FieldCount - 1) | ForEach-Object { $r.GetName($_) }
    $w.WriteLine(($cols -join ','))
    $n = 0
    while ($r.Read()) {
      $vals = for ($i = 0; $i -lt $r.FieldCount; $i++) {
        if ($r.IsDBNull($i)) { '' } else {
          $v = [string]$r.GetValue($i)
          if ($v -match '[",\r\n]' -or $v -eq '') { '"' + $v.Replace('"', '""') + '"' } else { $v }
        }
      }
      $w.WriteLine(($vals -join ','))
      $n++
    }
    $r.Close(); $w.Close()
    $manifest.tables[$name] = @{ rows = $n; ms = $sw.ElapsedMilliseconds }
    Write-Host ("{0,-18} {1,8} rows  {2,6} ms" -f $name, $n, $sw.ElapsedMilliseconds)
  }
} finally { $conn.Close() }
$manifest | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $OutDir 'manifest.json')
