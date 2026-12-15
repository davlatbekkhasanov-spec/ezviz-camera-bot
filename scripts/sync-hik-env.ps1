# Face ID .env dan HIKVISION creds → ezviz .env (qiymatlar chiqarilmaydi)
$ErrorActionPreference = "Stop"
$Root = Split-Path $PSScriptRoot -Parent
$FaceEnv = Join-Path (Split-Path $Root -Parent) "face-id-bot\.env"
$Out = Join-Path $Root ".env"
if (-not (Test-Path $FaceEnv)) { throw "Topilmadi: $FaceEnv" }

function Get-EnvVal($name) {
  $line = Get-Content $FaceEnv | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -First 1
  if (-not $line) { return "" }
  return ($line -replace "^\s*$name\s*=\s*", "").Trim()
}

$user = Get-EnvVal "FACE_DEVICE_USER"
$pass = Get-EnvVal "FACE_DEVICE_PASSWORD"
if (-not $user) { $user = "admin" }
if (-not $pass) { throw "FACE_DEVICE_PASSWORD yo'q" }

$lines = @()
if (Test-Path $Out) { $lines = Get-Content $Out }
$map = @{
  "HIKVISION_USER"       = $user
  "HIKVISION_PASSWORD"  = $pass
  "PORT"                 = "8080"
  "IP_CAMERAS_JSON"      = "config/ip-cameras.json"
}
foreach ($k in $map.Keys) {
  $lines = $lines | Where-Object { $_ -notmatch "^\s*$k\s*=" }
  $lines += "$k=$($map[$k])"
}
$text = ($lines | Where-Object { $_ -ne "" }) -join "`n"
Set-Content -Path $Out -Encoding UTF8 -Value $text
Write-Host "OK: $Out yangilandi (HIKVISION_*, PORT=8080)"