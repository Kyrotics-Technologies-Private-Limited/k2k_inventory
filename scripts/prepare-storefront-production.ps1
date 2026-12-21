[CmdletBinding()]
param([Parameter(Mandatory)][string]$StorefrontRoot)

# Explicit local configuration update only; does not run gcloud, deploy, or write Firestore.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $StorefrontRoot).Path
$envPath = Join-Path $root 'server/.env.production'
$psPath = Join-Path $root 'deploy.ps1'
$shPath = Join-Path $root 'deploy.sh'
$mapping = @([IO.File]::ReadAllLines((Join-Path $PSScriptRoot '../server/.env.production')) | Where-Object { $_ -match '^WAREHOUSE_VARIANTS=' })
if ($mapping.Count -ne 1) { throw 'Inventory production mapping must be configured first.' }
$envText = [IO.File]::ReadAllText($envPath)
if ($envText -notmatch '(?m)^APP_ENV=production\s*$' -or $envText -notmatch '(?m)^FIREBASE_PROJECT_ID=univillage-503009\s*$') {
    throw 'Refusing to change a non-production Storefront configuration.'
}

function Set-ConfigLine([string]$text, [string]$name, [string]$line) {
    $pattern = '(?m)^(?:#[ \t]*)?' + [regex]::Escape($name) + '=[^\r\n]*'
    if ([regex]::Matches($text, $pattern).Count -gt 1) { throw "Duplicate $name entries; inspect manually." }
    if ($text -notmatch $pattern) { return $text.TrimEnd("`r", "`n") + "`n" + $line + "`n" }
    return [regex]::Replace($text, $pattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($match) $line })
}
$envText = Set-ConfigLine $envText 'WAREHOUSE_VARIANTS' $mapping[0]
$envText = Set-ConfigLine $envText 'CLOUD_RUN_INVENTORY_API_URL' 'CLOUD_RUN_INVENTORY_API_URL=https://univillage-admin-backend-hdnhw5l6lq-uc.a.run.app'
$envText = Set-ConfigLine $envText 'ALLOW_NONPROD_SERVICEABILITY_FALLBACK' 'ALLOW_NONPROD_SERVICEABILITY_FALLBACK=false'
$psText = [IO.File]::ReadAllText($psPath)
$shText = [IO.File]::ReadAllText($shPath)
$binding = 'ASSISTED_INTERNAL_SECRET=assisted-internal-secret:1'
if (-not $psText.Contains($binding)) {
    $old = "'RAZORPAY_WEBHOOK_SECRET=razorpay-webhook-secret:latest')"
    if (-not $psText.Contains($old)) { throw 'Storefront PowerShell secret list has changed; update manually.' }
    $psText = $psText.Replace($old, "'RAZORPAY_WEBHOOK_SECRET=razorpay-webhook-secret:latest', '$binding')")
}
if (-not $shText.Contains($binding)) {
    $old = 'RAZORPAY_WEBHOOK_SECRET=razorpay-webhook-secret:latest"'
    if (-not $shText.Contains($old)) { throw 'Storefront Bash secret list has changed; update manually.' }
    $shText = $shText.Replace($old, ('RAZORPAY_WEBHOOK_SECRET=razorpay-webhook-secret:latest,' + $binding + '"'))
}
# Verify every required update before changing any file.
if (-not $psText.Contains($binding) -or -not $shText.Contains($binding) -or -not $envText.Contains($mapping[0])) {
    throw 'Expected production settings were not prepared.'
}
[IO.File]::WriteAllText($envPath, $envText)
[IO.File]::WriteAllText($psPath, $psText)
[IO.File]::WriteAllText($shPath, $shText)
Write-Host 'Storefront local production settings and both deployment scripts updated. No deployment or cloud data writes performed.'
