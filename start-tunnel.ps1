# Starts keygen + free Cloudflare quick tunnel (no domain).
# Requires: Node.js, and cloudflared in PATH
#   winget install Cloudflare.cloudflared
#   or download from https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/install-and-setup/installation/

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path ".env")) {
  Write-Host "No .env found. Copy .env.example to .env and set EASYAUTH_BOT_TOKEN first." -ForegroundColor Yellow
  exit 1
}

$cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $cloudflared) {
  Write-Host "cloudflared not found." -ForegroundColor Red
  Write-Host "Install: winget install Cloudflare.cloudflared"
  Write-Host "Then re-run this script."
  exit 1
}

Write-Host "Starting keygen on port 3000..." -ForegroundColor Cyan
$node = Start-Process -FilePath "node" -ArgumentList "server.js" -WorkingDirectory $PSScriptRoot -PassThru -NoNewWindow

Start-Sleep -Seconds 1

Write-Host ""
Write-Host "Starting Cloudflare tunnel..." -ForegroundColor Cyan
Write-Host "Copy the https://....trycloudflare.com URL into LootLabs as:" -ForegroundColor Yellow
Write-Host "  Destination:  https://THAT-URL/?s=YOUR_CLAIM_SECRET"
Write-Host "  Postback:     https://THAT-URL/api/lootlabs/postback"
Write-Host ""
Write-Host "Press Ctrl+C to stop tunnel + server." -ForegroundColor DarkGray
Write-Host ""

try {
  & cloudflared tunnel --url http://localhost:3000
} finally {
  if ($node -and -not $node.HasExited) {
    Stop-Process -Id $node.Id -Force -ErrorAction SilentlyContinue
  }
}
