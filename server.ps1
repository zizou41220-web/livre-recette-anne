$port = 8080
$rootFull = [System.IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\') + '\'

# Detection fiable de l'adresse IP Wi-Fi / Ethernet active (exclut WSL, Hyper-V, VPN, Loopback)
$localIp = $null
try {
    $activeAdapters = Get-NetAdapter -ErrorAction SilentlyContinue | Where-Object {
        $_.Status -eq 'Up' -and
        $_.Name -notmatch '(?i)wsl|hyper-v|vethernet|loopback|virtual|vpn|tunnel|tailscale|zerotier|bluetooth' -and
        $_.InterfaceDescription -notmatch '(?i)hyper-v|virtual|loopback|tap|tun|vpn|wsl|bluetooth|cisco|fortinet|wireguard|openvpn'
    }
    if ($activeAdapters) {
        $adapterIndices = $activeAdapters | ForEach-Object { $_.ifIndex }
        $localIp = (
            Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object {
                $adapterIndices -contains $_.InterfaceIndex -and
                $_.IPAddress -notlike '127.*' -and
                $_.IPAddress -notlike '169.254.*' -and
                $_.PrefixOrigin -ne 'WellKnown'
            } |
            Sort-Object -Property InterfaceMetric |
            Select-Object -First 1 -ExpandProperty IPAddress
        )
    }
} catch {
    $localIp = $null
}

$lanListening = $false
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$port/")

if ($localIp) {
    try {
        $listener.Prefixes.Add("http://${localIp}:$port/")
        $listener.Start()
        $lanListening = $true
        Write-Host "Serveur local demarre sur http://localhost:$port/ et http://${localIp}:$port/" -ForegroundColor Green
    } catch {
        try { $listener.Close() } catch {}
        $listener = New-Object System.Net.HttpListener
        $listener.Prefixes.Add("http://localhost:$port/")
        $listener.Start()
        $lanListening = $false
        Write-Host "Serveur local demarre sur http://localhost:$port/ (ecoute Wi-Fi LAN indisponible sans droits administrateur)" -ForegroundColor Yellow
    }
} else {
    $listener.Start()
    Write-Host "Serveur local demarre sur http://localhost:$port/ (aucune carte Wi-Fi/Ethernet active detectee)" -ForegroundColor Yellow
}

$allowedOrigins = @(
    "http://localhost:$port",
    "http://127.0.0.1:$port"
)
if ($lanListening -and $localIp) {
    $allowedOrigins += "http://${localIp}:$port"
}

# Whitelist stricte d'extensions web publiques
$mimeTypes = @{
    ".html"        = "text/html; charset=utf-8"
    ".css"         = "text/css; charset=utf-8"
    ".js"          = "application/javascript; charset=utf-8"
    ".webmanifest" = "application/manifest+json; charset=utf-8"
    ".json"        = "application/json; charset=utf-8"
    ".png"         = "image/png"
    ".jpg"         = "image/jpeg"
    ".jpeg"        = "image/jpeg"
    ".webp"        = "image/webp"
    ".svg"         = "image/svg+xml"
    ".ico"         = "image/x-icon"
}

function Set-LocalCorsHeaders($request, $response, $allowedList) {
    $origin = $request.Headers["Origin"]
    $response.AddHeader("Vary", "Origin")
    if ($origin -and ($allowedList -contains $origin)) {
        $response.AddHeader("Access-Control-Allow-Origin", $origin)
    }
}

try {
    while ($listener.IsListening) {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response
        try {
            $response.AddHeader("Cache-Control", "no-store")
            Set-LocalCorsHeaders $request $response $allowedOrigins

            $rawLocalPath = $request.Url.LocalPath
            $urlPath = [System.Uri]::UnescapeDataString($rawLocalPath)

            if ($urlPath -eq "/api/local-ip") {
                $response.ContentType = "application/json; charset=utf-8"
                if ($lanListening -and $localIp) {
                    $payload = "{`"ip`":`"$localIp`",`"url`":`"http://${localIp}:$port/`",`"lanListening`":true}"
                } else {
                    $payload = "{`"ip`":null,`"url`":null,`"lanListening`":false}"
                }
                $jsonBytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
                $response.ContentLength64 = $jsonBytes.Length
                if ($request.HttpMethod -ne "HEAD") {
                    $response.OutputStream.Write($jsonBytes, 0, $jsonBytes.Length)
                }
                continue
            }

            if ($urlPath -eq "/" -or $urlPath -eq "") {
                $urlPath = "/index.html"
            }

            # Bloquer les sequences de traversee, caracteres interdits et dossiers/fichiers internes
            $normalizedRel = $urlPath.TrimStart('/').Replace('/', '\')
            $segments = $normalizedRel -split '\\'
            $isBlocked = (
                $normalizedRel.Contains('..') -or
                $normalizedRel.Contains(':') -or
                $normalizedRel.Contains([char]0) -or
                @($segments | Where-Object { $_ -like '.*' -or $_ -ieq 'supabase' -or $_ -ieq 'AGENTS.md' }).Count -gt 0
            )

            if ($isBlocked) {
                $response.StatusCode = 403
                $errBytes = [System.Text.Encoding]::UTF8.GetBytes("403 Forbidden")
                $response.ContentLength64 = $errBytes.Length
                if ($request.HttpMethod -ne "HEAD") {
                    $response.OutputStream.Write($errBytes, 0, $errBytes.Length)
                }
                continue
            }

            $candidatePath = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot $normalizedRel))
            $isInsideRoot = $candidatePath.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)
            $ext = [System.IO.Path]::GetExtension($candidatePath).ToLowerInvariant()
            $isAllowedExt = $mimeTypes.ContainsKey($ext)

            if (-not $isInsideRoot -or -not $isAllowedExt) {
                $response.StatusCode = 403
                $errBytes = [System.Text.Encoding]::UTF8.GetBytes("403 Forbidden")
                $response.ContentLength64 = $errBytes.Length
                if ($request.HttpMethod -ne "HEAD") {
                    $response.OutputStream.Write($errBytes, 0, $errBytes.Length)
                }
                continue
            }

            if (Test-Path -LiteralPath $candidatePath -PathType Leaf) {
                $response.ContentType = $mimeTypes[$ext]
                $bytes = [System.IO.File]::ReadAllBytes($candidatePath)
                $response.ContentLength64 = $bytes.Length

                if ($request.HttpMethod -ne "HEAD") {
                    $response.OutputStream.Write($bytes, 0, $bytes.Length)
                }
            } else {
                $response.StatusCode = 404
                $errBytes = [System.Text.Encoding]::UTF8.GetBytes("404 Not Found")
                $response.ContentLength64 = $errBytes.Length
                if ($request.HttpMethod -ne "HEAD") {
                    $response.OutputStream.Write($errBytes, 0, $errBytes.Length)
                }
            }
        } catch {
            # Ignore individual client disconnects
        } finally {
            try { $response.Close() } catch {}
        }
    }
} finally {
    try { $listener.Stop() } catch {}
    try { $listener.Close() } catch {}
}
