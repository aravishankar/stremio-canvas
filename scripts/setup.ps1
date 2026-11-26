$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
Push-Location $root
try {
    $install = if ($env:STREMIO_INSTALL) { $env:STREMIO_INSTALL } else { Join-Path $env:LOCALAPPDATA 'Programs/Stremio' }
    foreach ($name in 'server.js','ffmpeg.exe','ffprobe.exe','stremio-runtime.exe') {
        if (!(Test-Path -LiteralPath (Join-Path $install $name))) { throw "Missing $name. Install Stremio Desktop or set STREMIO_INSTALL." }
    }
    if (!(Test-Path -LiteralPath 'node_modules/mediabunny/package.json')) { throw 'Run pnpm install --frozen-lockfile first.' }
    $env:STREMIO_INSTALL = $install
    node scripts/init.mjs
    if ($LASTEXITCODE) { throw 'Local configuration setup failed.' }
    & (Join-Path $PSScriptRoot 'build-web.ps1')
    node scripts/media.mjs
    if ($LASTEXITCODE) { throw 'Generating the demo failed.' }
    Write-Host 'Setup complete. Run pnpm start. Your gateway login is in .local/credentials.json.'
} finally { Pop-Location }
