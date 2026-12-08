<#
.SYNOPSIS
  One-command setup of Agent HQ on a Windows machine, served at https://hub.goelagents.in.

.DESCRIPTION
  Works with or without admin rights; the script decides:

  Admin mode (you are an administrator, or approve the UAC prompt)
    - hosts file maps the name to 127.0.0.1, so it works in every browser, curl and scripts
    - the gateway's root CA is trusted machine-wide

  No-admin mode (standard user, UAC declined, or -Mode User)
    - the root CA is trusted in YOUR certificate store (Windows asks you to confirm once)
    - an "Agent HQ" shortcut (Desktop + Start menu) opens the app in its own Edge/Chrome window
      that maps the name to 127.0.0.1 itself; no hosts file needed
    - elsewhere (other browser windows, curl, scripts) use http://127.0.0.1:<HQ_PORT>

  Steps: check Docker and port 443 -> create .env -> start containers -> wait for health ->
  export the gateway CA -> admin or no-admin trust -> verify over HTTPS. Safe to run again.
  Works in Windows PowerShell 5.1 and PowerShell 7.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup.ps1                # auto: admin if possible, else no-admin
  powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Mode User     # never ask for admin
  powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Rebuild       # after pulling new code
  powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Uninstall     # remove everything it added
#>
param(
    [ValidateSet("Auto", "Admin", "User")][string]$Mode = "Auto",
    [switch]$Rebuild,
    [switch]$Uninstall,
    [switch]$KeepData,      # with -Uninstall: keep the database volume
    [switch]$NoLaunch,      # no-admin mode: do not open the app window at the end
    [switch]$TrustOnly,     # internal: the elevated half of the script
    [string]$Domain = ""
)
$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot
$CertFile = Join-Path $PSScriptRoot "gateway\local-root-ca.crt"
$HostsFile = "$env:SystemRoot\System32\drivers\etc\hosts"
$CaName = "Caddy Local Authority"
$AppName = "Agent HQ"
$ProfileDir = Join-Path $env:LOCALAPPDATA "AgentHQ\browser"
$Shortcuts = @(
    (Join-Path ([Environment]::GetFolderPath("Desktop")) "$AppName.lnk"),
    (Join-Path ([Environment]::GetFolderPath("Programs")) "$AppName.lnk")
)

function Say($msg) { Write-Host "==> $msg" -ForegroundColor Cyan }
function Ok($msg) { Write-Host "    OK  $msg" -ForegroundColor Green }
function Warn($msg) { Write-Host "    !!  $msg" -ForegroundColor Yellow }
function Fail($msg) { Write-Host "    FAIL $msg" -ForegroundColor Red; exit 1 }

function Get-EnvValue($name, $default) {
    if (Test-Path .env) {
        $line = Get-Content .env | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -Last 1
        if ($line) { $v = ($line -split "=", 2)[1].Trim(); if ($v) { return $v } }
    }
    return $default
}
if (-not $Domain) { $Domain = Get-EnvValue "HQ_DOMAIN" "hub.goelagents.in" }
$HostsLine = "127.0.0.1 $Domain  # Agent HQ gateway"
$HostsPattern = "^\s*127\.0\.0\.1\s+$([regex]::Escape($Domain))(\s|$)"

# ---------- admin detection ----------
function Get-AdminState {
    # Elevated: running as admin now. CanElevate: member of Administrators (UAC prompt will work).
    # None: standard user; a UAC prompt would ask for someone else's admin password.
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ((New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        return "Elevated"
    }
    # with UAC the Administrators group (S-1-5-32-544) is in the token as "deny only" until elevation
    $groups = whoami.exe /groups /fo csv 2>$null | Out-String
    if ($groups -match "S-1-5-32-544") { return "CanElevate" }
    return "None"
}

function Test-HostsOk { return [bool](Select-String -Path $HostsFile -Pattern $HostsPattern -Quiet) }
function Get-Thumbprint {
    return (New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertFile)).Thumbprint
}
function Test-Trusted($store) {
    if (-not (Test-Path $CertFile)) { return $false }
    $t = Get-Thumbprint
    return [bool](Get-ChildItem "Cert:\$store\Root" | Where-Object { $_.Thumbprint -eq $t })
}
function Invoke-Elevated([string[]]$extra) {
    # returns $true when the elevated half ran and succeeded; $false when UAC was declined or failed
    $exe = (Get-Process -Id $PID).Path
    $argv = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"", "-Domain", $Domain) + $extra
    Say "Asking Windows for admin rights (approve the prompt, or cancel to use the no-admin setup)"
    try {
        $p = Start-Process -FilePath $exe -Verb RunAs -Wait -PassThru -ArgumentList $argv
        return ($p.ExitCode -eq 0)
    } catch {
        return $false
    }
}

function Find-Browser {
    $candidates = @(
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
        "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe",
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
    )
    return $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}
function Get-LauncherArgs {
    # a separate profile, so the mapping applies even while the user's normal browser is open
    return "--user-data-dir=`"$ProfileDir`" --host-resolver-rules=`"MAP $Domain 127.0.0.1`" " +
           "--app=https://$Domain/overview --no-first-run --no-default-browser-check"
}

# ---------- elevated half: hosts file + machine certificate store ----------
if ($TrustOnly) {
    if ($Uninstall) {
        $keep = Get-Content $HostsFile | Where-Object { $_ -notmatch $HostsPattern }
        Set-Content -Path $HostsFile -Value $keep -Encoding ascii
        Get-ChildItem Cert:\LocalMachine\Root | Where-Object { $_.Subject -like "*$CaName*" } | Remove-Item
        exit 0
    }
    if (-not (Test-HostsOk)) { Add-Content -Path $HostsFile -Value "`r`n$HostsLine" -Encoding ascii }
    # a recreated gateway volume means a new CA: drop older Caddy roots, trust the current one
    $t = Get-Thumbprint
    Get-ChildItem Cert:\LocalMachine\Root | Where-Object { $_.Subject -like "*$CaName*" -and $_.Thumbprint -ne $t } | Remove-Item
    if (-not (Test-Trusted "LocalMachine")) { Import-Certificate -FilePath $CertFile -CertStoreLocation Cert:\LocalMachine\Root | Out-Null }
    ipconfig /flushdns | Out-Null
    exit 0
}

# ---------- uninstall ----------
if ($Uninstall) {
    Say "Stopping containers"
    if ($KeepData) { docker compose down } else { docker compose down -v }
    Say "Removing the no-admin pieces"
    foreach ($s in $Shortcuts) { if (Test-Path $s) { Remove-Item $s } }
    if (Test-Path $ProfileDir) { Remove-Item -Recurse -Force (Split-Path $ProfileDir) }
    Get-ChildItem Cert:\CurrentUser\Root | Where-Object { $_.Subject -like "*$CaName*" } |
        ForEach-Object { Remove-Item "Cert:\CurrentUser\Root\$($_.Thumbprint)" -ErrorAction SilentlyContinue }
    $machine = (Test-HostsOk) -or [bool](Get-ChildItem Cert:\LocalMachine\Root | Where-Object { $_.Subject -like "*$CaName*" })
    if ($machine) {
        $state = Get-AdminState
        if ($state -eq "Elevated") { & $PSCommandPath -TrustOnly -Uninstall -Domain $Domain }
        elseif ($state -eq "CanElevate" -and (Invoke-Elevated @("-TrustOnly", "-Uninstall"))) { }
        else { Warn "the hosts entry or machine-wide CA needs an administrator to remove" }
    }
    Ok "Agent HQ removed from this machine$(if ($KeepData) { ' (data volume kept)' })"
    exit 0
}

# ---------- 1. prerequisites ----------
Say "Checking prerequisites"
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Fail "Docker is not installed. Install Docker Desktop (needs admin once; ask IT if you have no admin rights)."
}
docker info *> $null
if ($LASTEXITCODE -ne 0) {
    Fail "Docker is not reachable. Start Docker Desktop. Without admin rights, your account must be in the 'docker-users' group (ask IT), then sign out and in."
}
docker compose version *> $null
if ($LASTEXITCODE -ne 0) { Fail "'docker compose' is missing. Update Docker Desktop." }
Ok "Docker is running"
$gatewayUp = (docker ps --filter "name=^agent-hq-gateway$" --format "{{.Names}}") -eq "agent-hq-gateway"
$busy = Get-NetTCPConnection -LocalPort 443 -State Listen -ErrorAction SilentlyContinue
if ($busy -and -not $gatewayUp) {
    $owner = (Get-Process -Id $busy[0].OwningProcess -ErrorAction SilentlyContinue).ProcessName
    Fail "Port 443 is already used by '$owner'. Stop it, or change the gateway port in docker-compose.yml."
}
Ok "Port 443 is available"

# ---------- 2. configuration ----------
if (-not (Test-Path .env)) {
    Copy-Item .env.example .env
    Ok "Created .env from .env.example (edit it to change port, token or defaults)"
} else { Ok ".env exists" }
$port = Get-EnvValue "HQ_PORT" "8000"

# ---------- 3. build and start ----------
Say "Building and starting containers (the first build takes a few minutes)"
if ($Rebuild) { docker compose up -d --build } else { docker compose up -d }
if ($LASTEXITCODE -ne 0) { Fail "docker compose failed; see the output above" }

# ---------- 4. health ----------
Say "Waiting for Agent HQ to become healthy"
$healthy = $false
for ($i = 0; $i -lt 60; $i++) {
    $s = docker inspect -f "{{.State.Health.Status}}" agent-hq 2>$null
    if ($s -eq "healthy") { $healthy = $true; break }
    Start-Sleep -Seconds 3
}
if (-not $healthy) { Fail "agent-hq is not healthy after 3 minutes. Check: docker logs agent-hq" }
Ok "agent-hq is healthy (also on http://127.0.0.1:$port)"

# ---------- 5. certificate ----------
Say "Exporting the gateway certificate authority"
$ok = $false
for ($i = 0; $i -lt 20; $i++) {
    docker cp agent-hq-gateway:/data/caddy/pki/authorities/local/root.crt $CertFile *> $null
    if ($LASTEXITCODE -eq 0) { $ok = $true; break }
    Start-Sleep -Seconds 1
}
if (-not $ok) { Fail "could not read the gateway CA. Check: docker logs agent-hq-gateway" }
Ok "Saved gateway\local-root-ca.crt (public certificate only)"

# ---------- 6. admin or no-admin trust ----------
$adminState = Get-AdminState
$useAdmin = $false
if ($Mode -ne "User") {
    if ((Test-HostsOk) -and (Test-Trusted "LocalMachine")) {
        Ok "$Domain already maps to 127.0.0.1 and the CA is trusted machine-wide"
        $useAdmin = $true
    } elseif ($adminState -eq "Elevated") {
        & $PSCommandPath -TrustOnly -Domain $Domain
        $useAdmin = ($LASTEXITCODE -eq 0)
    } elseif ($adminState -eq "CanElevate") {
        $useAdmin = Invoke-Elevated @("-TrustOnly")
        if (-not $useAdmin) { Warn "admin step was declined or failed" }
    } else {
        Warn "this account has no admin rights"
    }
    if (-not $useAdmin -and $Mode -eq "Admin") { Fail "admin mode was requested but admin rights are not available" }
}
$useAdmin = $useAdmin -and (Test-HostsOk) -and (Test-Trusted "LocalMachine")

if ($useAdmin) {
    Say "Admin mode: hosts entry and machine-wide CA"
    Ok "hosts entry and trusted CA in place"
} else {
    Say "No-admin mode: personal certificate store and an $AppName app shortcut"
    $t = Get-Thumbprint
    Get-ChildItem Cert:\CurrentUser\Root | Where-Object { $_.Subject -like "*$CaName*" -and $_.Thumbprint -ne $t } |
        ForEach-Object { Remove-Item "Cert:\CurrentUser\Root\$($_.Thumbprint)" -ErrorAction SilentlyContinue }
    if ((Test-Trusted "CurrentUser") -or (Test-Trusted "LocalMachine")) {
        Ok "CA already trusted"
    } else {
        Write-Host "    Windows will ask you to confirm installing the '$CaName' certificate: choose Yes." -ForegroundColor Yellow
        try {
            Import-Certificate -FilePath $CertFile -CertStoreLocation Cert:\CurrentUser\Root | Out-Null
            Ok "CA trusted for your account"
        } catch {
            Warn "could not trust the CA ($($_.Exception.Message.Trim())). The app still works; the browser will show a certificate warning once."
        }
    }
    $browser = Find-Browser
    if (-not $browser) { Fail "neither Microsoft Edge nor Google Chrome was found; install one, or use http://127.0.0.1:$port" }
    New-Item -ItemType Directory -Force -Path $ProfileDir | Out-Null
    $shell = New-Object -ComObject WScript.Shell
    foreach ($s in $Shortcuts) {
        New-Item -ItemType Directory -Force -Path (Split-Path $s) | Out-Null
        $lnk = $shell.CreateShortcut($s)
        $lnk.TargetPath = $browser
        $lnk.Arguments = Get-LauncherArgs
        $lnk.WorkingDirectory = Split-Path $browser
        $lnk.IconLocation = "$browser,0"
        $lnk.Description = "$AppName at https://$Domain"
        $lnk.Save()
    }
    Ok "Created the '$AppName' shortcut on the Desktop and in the Start menu ($(Split-Path $browser -Leaf))"
}

# ---------- 7. verify ----------
Say "Verifying https://$Domain"
# --resolve gives curl the same mapping the hosts file or the app window provides;
# --ssl-no-revoke: a local CA publishes no revocation list, and browsers do not require one
foreach ($path in @("/overview", "/agents", "/api/health")) {
    $code = & curl.exe -s --ssl-no-revoke --resolve "${Domain}:443:127.0.0.1" -o NUL -w "%{http_code}" "https://$Domain$path"
    if ($code -ne "200") {
        if ($useAdmin) { Fail "https://$Domain$path returned '$code' (curl exit $LASTEXITCODE)" }
        Warn "https://$Domain$path returned '$code' (curl exit $LASTEXITCODE); expected while the CA is not trusted"
    } else { Ok "https://$Domain$path -> 200, certificate valid" }
}

Write-Host ""
if ($useAdmin) {
    Write-Host "Agent HQ is ready: https://$Domain (any browser)" -ForegroundColor Green
    Write-Host "Restart your browser if it was open, so it picks up the new certificate authority."
} else {
    Write-Host "Agent HQ is ready (no-admin mode): open '$AppName' from the Start menu or Desktop" -ForegroundColor Green
    Write-Host "That window shows https://$Domain. Other browsers, curl and scripts: http://127.0.0.1:$port"
    if (-not $NoLaunch) { Start-Process -FilePath $Shortcuts[0] }
}
Write-Host "Next: open Settings and paste your OpenRouter key (it is stored in the app database, not in files)."
