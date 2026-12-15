# Sklad Wi‑Fi da: LAN ko‘prik + ixtiyoriy Tailscale Funnel
$ErrorActionPreference = "Stop"
$Root = Split-Path $PSScriptRoot -Parent
Set-Location $Root
& "$PSScriptRoot\sync-hik-env.ps1"

$ip = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object {
  $_.IPAddress -like "192.168.110.*" -and $_.PrefixOrigin -ne "WellKnown"
} | Select-Object -First 1).IPAddress

if (-not $ip) {
  Write-Host "DIQQAT: 192.168.110.x yo'q — avval sklad Wi‑Fi ga ulaning." -ForegroundColor Yellow
} else {
  Write-Host "LAN IP: $ip  →  http://${ip}:8080/watch" -ForegroundColor Green
}

$existing = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue
if ($existing) {
  Write-Host "8080 band — mavjud server ishlatiladi." -ForegroundColor Yellow
} else {
  Start-Process -WindowStyle Minimized -FilePath "node" -ArgumentList "start.mjs" -WorkingDirectory $Root
  Start-Sleep -Seconds 3
  curl.exe -sS "http://127.0.0.1:8080/health" | Write-Host
}

$ts = "C:\Program Files\Tailscale\tailscale.exe"
if (Test-Path $ts) {
  $st = & $ts status 2>&1 | Out-String
  if ($st -match "Logged out") {
    Write-Host "Tailscale logout — public Railway uchun: tailscale login + funnel 8080" -ForegroundColor Yellow
  } else {
    Write-Host "Tailscale: funnel 8080 ni qo'lda ishga tushiring (public URL uchun)." -ForegroundColor Cyan
  }
}