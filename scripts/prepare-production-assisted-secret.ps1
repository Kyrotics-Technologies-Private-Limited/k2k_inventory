[CmdletBinding()]
param()

# Run explicitly in an authenticated Cloud SDK terminal. No deployment or Firestore writes.
$ErrorActionPreference = 'Stop'
$project = 'univillage-503009'
$region = 'us-central1'
$secret = 'assisted-internal-secret'
$services = @('univillage-backend', 'univillage-admin-backend')
$null = Get-Command gcloud
$null = Get-Command node

function Invoke-Gcloud {
    & gcloud @args
    if ($LASTEXITCODE -ne 0) { throw "gcloud failed (exit $LASTEXITCODE). No deployment was attempted." }
}

# Resolve both actual runtime identities before making any change.
$accounts = @($services | ForEach-Object {
    $account = Invoke-Gcloud run services describe $_ "--project=$project" "--region=$region" '--format=value(spec.template.spec.serviceAccountName)'
    if (-not $account -or $account -notmatch '^[^\s@]+@[^\s@]+\.gserviceaccount\.com$') {
        throw "Cannot verify the runtime service account for $_."
    }
    $account
} | Sort-Object -Unique)

# A list error is fatal; it must not be mistaken for a missing secret.
$existing = @(Invoke-Gcloud secrets list "--project=$project" "--filter=name=$secret" '--format=value(name)')
if ($existing.Count -eq 0) {
    # CSPRNG; send the value only to Secret Manager on stdin, never to console or disk.
    $generated = & node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
    if ($LASTEXITCODE -ne 0 -or $generated -cnotmatch '^[a-f0-9]{64}$') { throw 'Secure secret generation failed.' }
    try {
        $generated | & gcloud secrets create $secret "--project=$project" '--replication-policy=automatic' '--data-file=-' '--quiet'
        if ($LASTEXITCODE -ne 0) { throw 'Secret creation failed. Inspect Secret Manager before retrying.' }
    } finally {
        $generated = $null
    }
} elseif ($existing.Count -ne 1 -or $existing[0] -notmatch "(^|/)$secret$") {
    throw 'Secret lookup returned unexpected results; no credentials were changed.'
}

# Do not rotate or overwrite an existing credential. Both services pin version 1.
$state = Invoke-Gcloud secrets versions describe 1 "--secret=$secret" "--project=$project" '--format=value(state)'
if ($state -cne 'ENABLED') { throw 'Secret version 1 must be enabled; inspect the existing secret manually.' }

foreach ($account in $accounts) {
    Invoke-Gcloud secrets add-iam-policy-binding $secret "--project=$project" "--member=serviceAccount:$account" '--role=roles/secretmanager.secretAccessor' '--quiet' '--format=none'
}
Write-Host 'Production assisted secret version 1 is enabled and both runtime identities have secret access. No services were deployed.'
