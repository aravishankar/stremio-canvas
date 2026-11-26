$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$web = Join-Path $root 'stremio-web'
$revision = 'dcb51f10c759e1173bae1e2c23b920777e91e128'
$upstream = 'https://github.com/Stremio/stremio-web.git'
if (!(Test-Path (Join-Path $web '.git'))) {
    git init --quiet $web
    if ($LASTEXITCODE) { throw 'Could not initialize the upstream checkout.' }
}
git -C $web rev-parse --verify --quiet "$revision^{commit}" | Out-Null
if ($LASTEXITCODE) {
    git -C $web fetch --depth 1 $upstream $revision
    if ($LASTEXITCODE) { throw 'Could not download the pinned Stremio Web revision.' }
}
git -C $web checkout --quiet --detach $revision
if ($LASTEXITCODE) { throw 'Could not check out the pinned revision.' }
Copy-Item -Path (Join-Path $root 'web-overlay/*') -Destination $web -Recurse -Force
$pnpm = (Get-Command pnpm.cmd -ErrorAction Stop).Source
Push-Location $web
try {
    & $pnpm install --frozen-lockfile
    if ($LASTEXITCODE) { throw 'Installing Stremio Web dependencies failed.' }
    & $pnpm run build
    if ($LASTEXITCODE) { throw 'Building Stremio Web failed.' }
} finally { Pop-Location }
node (Join-Path $PSScriptRoot 'compress.mjs')
if ($LASTEXITCODE) { throw 'Preparing compressed static assets failed.' }
