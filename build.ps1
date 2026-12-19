<#
    打交付包：关掉在跑的窗口 → nsh package → 覆盖 dist\nshsnap-win64 → 打 zip。
    入口是 build.cmd（这里只是它的实现）。产物地址固定，见 AGENTS.md 第 4 条：

      .nsh\dist\nshsnap\           nsh package 的原始输出（exe + nsh\）
      dist\nshsnap-win64\          交付副本（同上结构）
      dist\nshsnap-win64.zip       整包

    两个坑都写在脚本里：nsh 必须用官方 cargo（PATH 首位），exe 被在跑的窗口占用时
    复制会失败，所以默认先关掉。
#>
[CmdletBinding()]
param(
    # 不关已经在跑的 nshsnap（exe 被占用时复制会失败，只在确认没人用时加）
    [switch]$NoClose
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = $PSScriptRoot
# 拆成独立仓库后，本项目就是仓库根目录（以前在 nshsnap\native）。
$Repo = $Root
$Stage = Join-Path $Root '.nsh\dist'
$Native = Join-Path $Stage 'nshsnap'
$Out = Join-Path $Repo 'dist\nshsnap-win64'
$Zip = Join-Path $Repo 'dist\nshsnap-win64.zip'

function Write-Step([string]$Text) { Write-Host $Text -ForegroundColor Cyan }

# nsh 用 PATH 上的 cargo 编宿主，本机那个是 fork（AGENTS.md 第 1 条）：
# 把 rustup 工具链的 bin 放到最前面，nsh 才拿得到官方 cargo。
$cargoPath = (& rustup which cargo) 2>$null
if (-not $cargoPath) {
    throw '找不到 rustup / 官方 cargo：PATH 上没有 rustup，nsh 会落到 fork 上（AGENTS.md 第 1 条）'
}
$env:PATH = (Split-Path $cargoPath.Trim()) + ';' + $env:PATH
Write-Step "→ cargo: $(Split-Path $cargoPath.Trim())\cargo.exe"

$names = @('nshsnap', 'nsh-app-nshsnap-native-windows-host')

if (-not $NoClose) {
    $running = @(Get-Process -Name $names -ErrorAction SilentlyContinue)
    if ($running.Count -gt 0) {
        Write-Step "→ 关掉 $($running.Count) 个在跑的 nshsnap（exe 被占用就覆盖不了）..."
        $running | Stop-Process -Force
        for ($i = 0; $i -lt 24; $i++) {
            Start-Sleep -Milliseconds 250
            if (-not (Get-Process -Name $names -ErrorAction SilentlyContinue)) { break }
        }
        if (Get-Process -Name $names -ErrorAction SilentlyContinue) {
            throw '还有 nshsnap 进程没退掉，先手动关掉窗口再打'
        }
    }
}

Write-Step '→ nsh package --target windows -o .nsh\dist ...'
Push-Location $Root
try {
    & nsh package --target windows -o '.nsh\dist'
    if ($LASTEXITCODE -ne 0) { throw "nsh package 失败（exit $LASTEXITCODE）" }
} finally {
    Pop-Location
}

$exe = Join-Path $Native 'nshsnap.exe'
if (-not (Test-Path -LiteralPath $exe)) { throw "打包跑完了但没有 $exe" }

# nsh.json 里设置了 "updater" 后，nsh package 会额外写出按发布命名的更新归档：
# nshsnap-<version>-windows-<arch>.zip（不再是 nshsnap.zip）。
$app = Get-Content -LiteralPath (Join-Path $Root 'nsh.json') -Raw | ConvertFrom-Json
$appVersion = [string]$app.version
$releaseRepo = [string]$app.updater.github
$releaseTag = "v$appVersion"
$releaseBase = "https://github.com/$releaseRepo/releases/download/$releaseTag"

$archive = Get-ChildItem -LiteralPath $Stage -Filter "nshsnap-$appVersion-windows-*.zip" -File -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $archive) {
    throw "打包产物里没有更新归档 nshsnap-$appVersion-windows-*.zip（nsh.json 的 updater 是否生效？）"
}

Write-Step '→ nsh update-manifest（生成 latest.json）...'
$manifestArgs = @('update-manifest', $archive.FullName, '--base-url', $releaseBase, '-o', $Stage)
$notes = Join-Path $Root 'CHANGES.md'
if (Test-Path -LiteralPath $notes) { $manifestArgs += @('--notes', $notes) }
Push-Location $Root
try {
    & nsh @manifestArgs
    if ($LASTEXITCODE -ne 0) { throw "nsh update-manifest 失败（exit $LASTEXITCODE）" }
} finally {
    Pop-Location
}
$manifest = Join-Path $Stage 'latest.json'
if (-not (Test-Path -LiteralPath $manifest)) { throw "update-manifest 跑完了但没有 $manifest" }

Write-Step "→ 覆盖 $Out ..."
New-Item -ItemType Directory -Path $Out -Force | Out-Null
# 先删旧的 nsh\，否则换过名的资源会留在交付目录里
$staleNsh = Join-Path $Out 'nsh'
if (Test-Path -LiteralPath $staleNsh) { Remove-Item -LiteralPath $staleNsh -Recurse -Force }
& robocopy $Native $Out /E /NFL /NDL /NJH /NJS /NP | Out-Null
# robocopy：0–7 是成功（1 表示复制了文件），8 以上才是失败
if ($LASTEXITCODE -ge 8) { throw "复制到 $Out 失败（robocopy exit $LASTEXITCODE）" }

$zipSource = $archive.FullName
if (Test-Path -LiteralPath $zipSource) { Copy-Item -LiteralPath $zipSource -Destination $Zip -Force }

# 更新发布要上传到 GitHub Release 的两个文件：归档和 latest.json
$distDir = Join-Path $Repo 'dist'
New-Item -ItemType Directory -Path $distDir -Force | Out-Null
Copy-Item -LiteralPath $archive.FullName -Destination (Join-Path $distDir $archive.Name) -Force
Copy-Item -LiteralPath $manifest -Destination (Join-Path $distDir 'latest.json') -Force

$copied = Join-Path $Out 'nshsnap.exe'
if ((Get-FileHash -LiteralPath $exe).Hash -ne (Get-FileHash -LiteralPath $copied).Hash) {
    throw "交付目录里的 exe 与打包产物不一致：$copied"
}

$commit = (& git -C $Repo rev-parse --short HEAD) 2>$null
$size = [math]::Round((Get-Item -LiteralPath $copied).Length / 1MB, 1)
Write-Host ''
Write-Host "  好了（$commit）：$copied  ($size MB)" -ForegroundColor Green
if (Test-Path -LiteralPath $Zip) {
    $zipSize = [math]::Round((Get-Item -LiteralPath $Zip).Length / 1MB, 1)
    Write-Host "  整包：$Zip  ($zipSize MB)" -ForegroundColor Green
}
Write-Host "  发布：把 $($archive.Name) 和 latest.json（都在 dist\）上传到 GitHub Release $releaseTag" -ForegroundColor Green
exit 0
