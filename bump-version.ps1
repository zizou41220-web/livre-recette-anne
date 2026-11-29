<#
.SYNOPSIS
    Incrémente automatiquement le numéro de version PWA (vXX) dans index.html, app.js et sw.js.
.EXAMPLE
    .\bump-version.ps1
    .\bump-version.ps1 -Version 17
#>
param(
    [int]$Version = 0
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

$swPath = Join-Path $root 'sw.js'
$indexPath = Join-Path $root 'index.html'
$appPath = Join-Path $root 'app.js'

foreach ($f in @($swPath, $indexPath, $appPath)) {
    if (-not (Test-Path $f)) {
        Write-Error "Fichier introuvable : $f"
        exit 1
    }
}

$swContent = [System.IO.File]::ReadAllText($swPath, $utf8NoBom)
$match = [regex]::Match($swContent, "recettes-anne-v(\d+)")
if (-not $match.Success) {
    Write-Error "Impossible de détecter la version actuelle dans sw.js (motif recettes-anne-vXX)."
    exit 1
}

$currentVer = [int]$match.Groups[1].Value
$newVer = if ($Version -gt 0) { $Version } else { $currentVer + 1 }

Write-Host "Passage de la version v$currentVer -> v$newVer..." -ForegroundColor Cyan

# 1. Mise à jour de sw.js
$newSw = $swContent `
    -replace "recettes-anne-v\d+", "recettes-anne-v$newVer" `
    -replace "style\.css\?v=\d+", "style.css?v=$newVer" `
    -replace "app\.js\?v=\d+", "app.js?v=$newVer"

# 2. Mise à jour de app.js
$appContent = [System.IO.File]::ReadAllText($appPath, $utf8NoBom)
$newApp = $appContent -replace "sw\.js\?v=\d+", "sw.js?v=$newVer"

# 3. Mise à jour de index.html
$indexContent = [System.IO.File]::ReadAllText($indexPath, $utf8NoBom)
$newIndex = $indexContent `
    -replace "style\.css\?v=\d+", "style.css?v=$newVer" `
    -replace "app\.js\?v=\d+", "app.js?v=$newVer" `
    -replace "v\d+ Pro", "v$newVer Pro"

# Vérifications avant écriture
$checks = @(
    @{ Name = 'sw.js (CACHE_NAME)'; Ok = ($newSw -match "recettes-anne-v$newVer") },
    @{ Name = 'sw.js (style.css)'; Ok = ($newSw -match "style\.css\?v=$newVer") },
    @{ Name = 'sw.js (app.js)'; Ok = ($newSw -match "app\.js\?v=$newVer") },
    @{ Name = 'app.js (sw.js)'; Ok = ($newApp -match "sw\.js\?v=$newVer") },
    @{ Name = 'index.html (style.css)'; Ok = ($newIndex -match "style\.css\?v=$newVer") },
    @{ Name = 'index.html (app.js)'; Ok = ($newIndex -match "app\.js\?v=$newVer") },
    @{ Name = 'index.html (badge Pro)'; Ok = ($newIndex -match "v$newVer Pro") }
)

foreach ($chk in $checks) {
    if (-not $chk.Ok) {
        Write-Error "Échec de vérification pour : $($chk.Name)"
        exit 1
    }
}

[System.IO.File]::WriteAllText($swPath, $newSw, $utf8NoBom)
[System.IO.File]::WriteAllText($appPath, $newApp, $utf8NoBom)
[System.IO.File]::WriteAllText($indexPath, $newIndex, $utf8NoBom)

Write-Host "SUCCÈS : Tous les fichiers sont maintenant en v$newVer Pro !" -ForegroundColor Green
