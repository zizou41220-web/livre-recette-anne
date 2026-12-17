<#
.SYNOPSIS
    Incrémente automatiquement le numéro de version PWA (vXX) dans index.html, app.js et sw.js.
.EXAMPLE
    .\bump-version.ps1
    .\bump-version.ps1 -Version 20
#>
param(
    [int]$Version = 0
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

# Valider explicitement -Version si fourni (interdire les valeurs <= 0)
if ($PSBoundParameters.ContainsKey('Version') -and $Version -le 0) {
    Write-Error "Le paramètre -Version doit être un entier strictement positif (reçu : $Version)."
    exit 1
}

$swPath = Join-Path $root 'sw.js'
$indexPath = Join-Path $root 'index.html'
$appPath = Join-Path $root 'app.js'

foreach ($f in @($swPath, $indexPath, $appPath)) {
    if (-not (Test-Path -LiteralPath $f)) {
        Write-Error "Fichier introuvable : $f"
        exit 1
    }
}

$swContent = [System.IO.File]::ReadAllText($swPath, $utf8NoBom)
$appContent = [System.IO.File]::ReadAllText($appPath, $utf8NoBom)
$indexContent = [System.IO.File]::ReadAllText($indexPath, $utf8NoBom)

# Vérifier la cohérence initiale des versions dans les 3 fichiers
$initialMarkers = @(
    @{ Name = 'sw.js (CACHE_NAME)'; Match = [regex]::Match($swContent, "recettes-anne-v(\d+)") },
    @{ Name = 'sw.js (style.css)';  Match = [regex]::Match($swContent, "style\.css\?v=(\d+)") },
    @{ Name = 'sw.js (app.js)';     Match = [regex]::Match($swContent, "app\.js\?v=(\d+)") },
    @{ Name = 'app.js (sw.js)';     Match = [regex]::Match($appContent, "sw\.js\?v=(\d+)") },
    @{ Name = 'index.html (style.css)'; Match = [regex]::Match($indexContent, "style\.css\?v=(\d+)") },
    @{ Name = 'index.html (app.js)';    Match = [regex]::Match($indexContent, "app\.js\?v=(\d+)") },
    @{ Name = 'index.html (badge Pro)'; Match = [regex]::Match($indexContent, "v(\d+) Pro") }
)

foreach ($m in $initialMarkers) {
    if (-not $m.Match.Success) {
        Write-Error "Marqueur de version introuvable dans : $($m.Name)"
        exit 1
    }
}

$detectedVersions = @($initialMarkers | ForEach-Object { [int]$_.Match.Groups[1].Value } | Select-Object -Unique)
if ($detectedVersions.Count -ne 1) {
    $summary = ($initialMarkers | ForEach-Object { "$($_.Name)=v$($_.Match.Groups[1].Value)" }) -join ', '
    Write-Error "Incohérence de version initiale détectée avant incrémentation : $summary"
    exit 1
}

$currentVer = $detectedVersions[0]
$newVer = if ($PSBoundParameters.ContainsKey('Version')) { $Version } else { $currentVer + 1 }

Write-Host "Passage de la version v$currentVer -> v$newVer..." -ForegroundColor Cyan

# 1. Préparer les nouveaux contenus
$newSw = $swContent `
    -replace "recettes-anne-v\d+", "recettes-anne-v$newVer" `
    -replace "style\.css\?v=\d+", "style.css?v=$newVer" `
    -replace "app\.js\?v=\d+", "app.js?v=$newVer"

$newApp = $appContent -replace "sw\.js\?v=\d+", "sw.js?v=$newVer"

$newIndex = $indexContent `
    -replace "style\.css\?v=\d+", "style.css?v=$newVer" `
    -replace "app\.js\?v=\d+", "app.js?v=$newVer" `
    -replace "v\d+ Pro", "v$newVer Pro"

# 2. Vérifications avant toute écriture disque
$checks = @(
    @{ Name = 'sw.js (CACHE_NAME)'; Ok = ($newSw -match "recettes-anne-v$newVer") },
    @{ Name = 'sw.js (style.css)';  Ok = ($newSw -match "style\.css\?v=$newVer") },
    @{ Name = 'sw.js (app.js)';     Ok = ($newSw -match "app\.js\?v=$newVer") },
    @{ Name = 'app.js (sw.js)';     Ok = ($newApp -match "sw\.js\?v=$newVer") },
    @{ Name = 'index.html (style.css)'; Ok = ($newIndex -match "style\.css\?v=$newVer") },
    @{ Name = 'index.html (app.js)';    Ok = ($newIndex -match "app\.js\?v=$newVer") },
    @{ Name = 'index.html (badge Pro)'; Ok = ($newIndex -match "v$newVer Pro") }
)

foreach ($chk in $checks) {
    if (-not $chk.Ok) {
        Write-Error "Échec de vérification pour : $($chk.Name)"
        exit 1
    }
}

# 3. Écriture atomique via fichiers temporaires + Move-Item -Force (avec rollback si erreur)
$targets = @(
    @{ Dest = $swPath;    Tmp = "$swPath.tmp.$PID";    Bak = "$swPath.bak.$PID";    Content = $newSw },
    @{ Dest = $appPath;   Tmp = "$appPath.tmp.$PID";   Bak = "$appPath.bak.$PID";   Content = $newApp },
    @{ Dest = $indexPath; Tmp = "$indexPath.tmp.$PID"; Bak = "$indexPath.bak.$PID"; Content = $newIndex }
)

$movedTargets = @()
try {
    foreach ($t in $targets) {
        [System.IO.File]::WriteAllText($t.Tmp, $t.Content, $utf8NoBom)
    }
    foreach ($t in $targets) {
        Copy-Item -LiteralPath $t.Dest -Destination $t.Bak -Force
        Move-Item -LiteralPath $t.Tmp -Destination $t.Dest -Force
        $movedTargets += $t
    }
    foreach ($t in $targets) {
        if (Test-Path -LiteralPath $t.Bak) { Remove-Item -LiteralPath $t.Bak -Force }
    }
} catch {
    # Nettoyage des temporaires et restauration des fichiers déjà déplacés
    foreach ($t in $movedTargets) {
        if (Test-Path -LiteralPath $t.Bak) {
            try { Move-Item -LiteralPath $t.Bak -Destination $t.Dest -Force } catch {}
        }
    }
    foreach ($t in $targets) {
        if (Test-Path -LiteralPath $t.Tmp) { try { Remove-Item -LiteralPath $t.Tmp -Force } catch {} }
        if (Test-Path -LiteralPath $t.Bak) { try { Remove-Item -LiteralPath $t.Bak -Force } catch {} }
    }
    throw
}

Write-Host "SUCCÈS : Tous les fichiers sont maintenant en v$newVer Pro !" -ForegroundColor Green
