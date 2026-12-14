# IP kamera skan — joriy tarmoq (192.168.110.x yoki boshqa).
# Ishlatish: powershell -File scripts\scan-lan-cameras.ps1
# Parollar kerak emas; faqat ochiq portlar va HTTP sarlavha.

param(
  [string]$Subnet = "",
  [int]$TimeoutMs = 800
)

$ErrorActionPreference = "SilentlyContinue"
$ports = @(80, 443, 554, 8000, 37777, 3702)

function Get-ActiveSubnet {
  $wifi = Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.PrefixOrigin -ne "WellKnown" -and $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" -and $_.IPAddress -notlike "172.29.*" } |
    Sort-Object -Property InterfaceMetric |
    Select-Object -First 1
  if (-not $wifi) { return $null }
  $ip = [System.Net.IPAddress]::Parse($wifi.IPAddress)
  $bits = $wifi.PrefixLength
  $mask = [uint32]([Math]::Pow(2, 32) - [Math]::Pow(2, 32 - $bits))
  $bytes = $ip.GetAddressBytes()
  if ([BitConverter]::IsLittleEndian) { [Array]::Reverse($bytes) }
  $ipInt = [BitConverter]::ToUInt32($bytes, 0)
  $netInt = $ipInt -band $mask
  $bcInt = $netInt -bor (-bnot $mask)
  return @{
    Cidr     = "$($wifi.IPAddress)/$bits"
    Start    = $netInt + 1
    End      = [Math]::Min($bcInt - 1, $netInt + 4094)
    Interface = (Get-NetAdapter -InterfaceIndex $wifi.InterfaceIndex -ErrorAction SilentlyContinue).Name
  }
}

function Test-PortQuick([string]$TargetIp, [int]$Port) {
  $tcp = New-Object System.Net.Sockets.TcpClient
  try {
    $iar = $tcp.BeginConnect($TargetIp, $Port, $null, $null)
    if (-not $iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) { return $false }
    $tcp.EndConnect($iar) | Out-Null
    return $true
  } catch { return $false }
  finally { $tcp.Close() }
}

function Get-HttpSnippet([string]$TargetIp, [int]$Port, [bool]$Ssl) {
  $scheme = if ($Ssl) { "https" } else { "http" }
  try {
    $req = [System.Net.HttpWebRequest]::Create("${scheme}://${TargetIp}:${Port}/")
    $req.Timeout = $TimeoutMs * 2
    $req.AllowAutoRedirect = $true
    $req.UserAgent = "KoraKuz-Scan/1"
    $res = $req.GetResponse()
    $title = ""
    $sr = New-Object IO.StreamReader($res.GetResponseStream())
    $html = $sr.ReadToEnd()
    if ($html -match "(?is)<title[^>]*>([^<]+)</title>") { $title = $Matches[1].Trim() }
    $res.Close()
    return $title
  } catch { return "" }
}

function Test-HikIsapi([string]$TargetIp) {
  foreach ($p in @(80, 443, 8000)) {
    if (-not (Test-PortQuick $TargetIp $p)) { continue }
    try {
      $req = [System.Net.HttpWebRequest]::Create("http://${TargetIp}:${p}/ISAPI/System/deviceInfo")
      $req.Timeout = $TimeoutMs * 3
      $req.Method = "GET"
      $res = $req.GetResponse()
      $code = [int]$res.StatusCode
      $res.Close()
      if ($code -eq 200 -or $code -eq 401) { return "ISAPI:$p (HTTP $code)" }
    } catch {
      $ex = $_.Exception
      if ($ex.Response -and [int]$ex.Response.StatusCode -eq 401) { return "ISAPI:$p (HTTP 401 digest)" }
    }
  }
  return ""
}

$sub = if ($Subnet) {
  $parts = $Subnet -split "/"
  $ip = [System.Net.IPAddress]::Parse($parts[0])
  $bits = [int]$parts[1]
  $mask = [uint32]([Math]::Pow(2, 32) - [Math]::Pow(2, 32 - $bits))
  $bytes = $ip.GetAddressBytes()
  if ([BitConverter]::IsLittleEndian) { [Array]::Reverse($bytes) }
  $ipInt = [BitConverter]::ToUInt32($bytes, 0)
  @{ Cidr = $Subnet; Start = ($ipInt -band $mask) + 1; End = ($ipInt -band $mask) -bor (-bnot $mask) - 1; Interface = "manual" }
} else { Get-ActiveSubnet }

if (-not $sub) { Write-Error "Aktiv IPv4 topilmadi"; exit 1 }

Write-Host "Skan: $($sub.Cidr) interfeys: $($sub.Interface)" -ForegroundColor Cyan
$results = @()
$total = [int]($sub.End - $sub.Start + 1)
if ($total -gt 512) {
  Write-Warning "Katta subnet ($total host). Faqat 512 tagacha."
  $sub.End = $sub.Start + 511
}

function UInt32-ToIp([uint32]$value) {
  $b0 = ($value -shr 24) -band 255
  $b1 = ($value -shr 16) -band 255
  $b2 = ($value -shr 8) -band 255
  $b3 = $value -band 255
  return "$b0.$b1.$b2.$b3"
}

for ($n = $sub.Start; $n -le $sub.End; $n++) {
  $addr = UInt32-ToIp ([uint32]$n)
  $open = @()
  foreach ($port in $ports) {
    if (Test-PortQuick $addr $port) { $open += $port }
  }
  if ($open.Count -eq 0) { continue }
  $title80 = if ($open -contains 80) { Get-HttpSnippet $addr 80 $false } else { "" }
  $hik = Test-HikIsapi $addr
  $likely = ($open -contains 554) -or $hik -or ($title80 -match "hik|dahua|camera|nvr|dvr|ipcam")
  $results += [PSCustomObject]@{
    ip          = $addr
    openPorts   = ($open -join ",")
    httpTitle   = $title80
    hikvision   = $hik
    likelyCamera = $likely
  }
  Write-Host "  $addr  ports=$($open -join ',')  $hik  $title80"
}

$outJson = Join-Path (Split-Path $PSScriptRoot -Parent) "config\ip-cameras.discovered.json"
$cameras = $results | Where-Object { $_.likelyCamera } | ForEach-Object {
  @{
    id      = ("cam-" + ($_.ip -replace "\.", "-"))
    label   = if ($_.hikvision) { "Hikvision $($_.ip)" } else { "IP cam $($_.ip)" }
    host    = $_.ip
    channel = 102
    enabled = $true
    notes   = "ports:$($_.openPorts); $($_.hikvision); title:$($_.httpTitle)"
  }
}
@{ scannedAt = (Get-Date).ToUniversalTime().ToString("o"); cidr = $sub.Cidr; cameras = $cameras } | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $outJson
Write-Host "Yozildi: $outJson ($($cameras.Count) kamera)" -ForegroundColor Green
$results | Format-Table -AutoSize