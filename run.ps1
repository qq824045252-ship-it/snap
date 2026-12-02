<#
    让宿主 exe 和界面 bundle 都是最新的，然后把 nshsnap 开起来。
    入口是 native\run.cmd（这里只是它的实现）。

    这台机器上 `nsh run` / `nsh build` 编「宿主」会挂在 E0463（AGENTS.md 第 3 条），
    所以分两条腿走：
      · 宿主 exe —— rustup 工具链里的官方 cargo，直接编 .nsh\rust\windows-host
      · 界面 bundle —— `nsh build`，出 .nsh\out\bundle.nshc（这条路是好的）

    两样都按时间戳增量：Rust 变了才重编 exe（约 16 秒增量），TSX/资源变了才重出
    bundle（Rust 没动时约 1 秒）。都没变就直接启动。
#>
[CmdletBinding()]
param(
    # 无条件重编宿主和 bundle，不看时间戳
    [switch]$Force,
    # 完全不编译，直接跑现有产物（产物缺失会报错）
    [switch]$NoBuild,
    # 开编之前先关掉已经在运行的 nshsnap 窗口（否则 exe 被占用，链接会失败）
    [switch]$Close,
    # 宿主打印每帧耗时
    [switch]$Trace,
    # 窗口初始大小，例如 1440x900
    [string]$WindowSize
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Toolchain = '1.97.1-x86_64-pc-windows-msvc'

$Root     = $PSScriptRoot
$ExePath  = Join-Path $Root 'target\debug\nsh-app-nshsnap-native-windows-host.exe'
$OutDir   = Join-Path $Root '.nsh\out'
$Bundle   = Join-Path $OutDir 'bundle.nshc'
$Manifest = Join-Path $Root '.nsh\rust\windows-host\Cargo.toml'
$Process  = 'nsh-app-nshsnap-native-windows-host'

function Write-Step([string]$Text) { Write-Host $Text -ForegroundColor Cyan }
function Write-Skip([string]$Text) { Write-Host $Text -ForegroundColor DarkGray }

# 一组文件/目录里最新的写入时间
function Get-NewestWrite {
    param([string[]]$Paths)
    $stamps = foreach ($p in $Paths) {
        if (Test-Path -LiteralPath $p -PathType Container) {
            Get-ChildItem -LiteralPath $p -Recurse -File -ErrorAction SilentlyContinue |
                Select-Object -ExpandProperty LastWriteTime
        } elseif (Test-Path -LiteralPath $p) {
            (Get-Item -LiteralPath $p).LastWriteTime
        }
    }
    if (-not $stamps) { return [datetime]::MinValue }
    ($stamps | Measure-Object -Maximum).Maximum
}

# 产物不存在，或比它的任何一个输入都旧
function Test-Stale {
    param([string]$Artifact, [string[]]$Inputs, [switch]$Always)
    if ($Always) { return $true }
    if (-not (Test-Path -LiteralPath $Artifact)) { return $true }
    (Get-NewestWrite -Paths $Inputs) -gt (Get-Item -LiteralPath $Artifact).LastWriteTime
}

$app = Get-Content -LiteralPath (Join-Path $Root 'nsh.json') -Raw | ConvertFrom-Json
$appId = if ($app.PSObject.Properties['id']) { $app.id } else { 'dev.nshsnap.desktop' }
$appName = if ($app.PSObject.Properties['name']) { $app.name } else { 'nshsnap' }

# 已经在跑的窗口会锁住 exe，重链接会失败
$running = @(Get-Process -Name $Process -ErrorAction SilentlyContinue)
if ($running.Count -gt 0 -and $Close) {
    Write-Step "→ 关掉已经在运行的 $($running.Count) 个窗口..."
    $running | Stop-Process -Force
    Start-Sleep -Milliseconds 700
    $running = @()
}

$rustInputs = @(
    (Join-Path $Root 'nsh.json')
    (Join-Path $Root 'ext\nshsnap-native\src')
    (Join-Path $Root 'ext\nshsnap-native\Cargo.toml')
    (Join-Path $Root 'ext\nshsnap-native\build.rs')
    (Join-Path $Root '.nsh\rust\windows-host')
    (Join-Path $Root '.nsh\rust\Cargo.lock')
    # 不列 .nsh\rust\hack、 .nsh\rust\Cargo.toml：nsh 每次 build 都会重写它们的
    # 时间戳（内容通常不变），列进来会让宿主每次都白编一遍。
)

$uiInputs = @(
    (Join-Path $Root 'nsh.json')
    (Join-Path $Root 'nsh.lock')
    (Join-Path $Root 'tsconfig.json')
    (Join-Path $Root 'App.tsx')
    (Join-Path $Root 'src')
    (Join-Path $Root 'assets')
)

if ($NoBuild) {
    $needExe = $false
    $needBundle = $false
    if (-not (Test-Path -LiteralPath $ExePath)) { throw "没有宿主 exe：$ExePath（去掉 -NoBuild 编一次）" }
    if (-not (Test-Path -LiteralPath $Bundle)) { throw "没有 bundle：$Bundle（去掉 -NoBuild 重出一次）" }
} else {
    $needExe = Test-Stale -Artifact $ExePath -Inputs $rustInputs -Always:$Force
    $needBundle = Test-Stale -Artifact $Bundle -Inputs $uiInputs -Always:$Force
}

if ($needExe -and $running.Count -gt 0) {
    throw "$($running.Count) 个 nshsnap 窗口开着，exe 被占用，编不出新文件。先关掉窗口，或加 -Close 让脚本帮你关。"
}

if ($needExe) {
    Write-Step "→ 用官方 cargo 编宿主 exe（$Toolchain）..."
    & rustup run $Toolchain cargo build --offline --manifest-path $Manifest --target-dir (Join-Path $Root 'target')
    if ($LASTEXITCODE -ne 0) { throw "宿主编译失败（exit $LASTEXITCODE）" }
    Write-Host "  好了：$ExePath" -ForegroundColor Green
} else {
    Write-Skip '→ 宿主 exe 已是最新，跳过编译。'
}

if ($needBundle) {
    Write-Step '→ 用 nsh build 出界面 bundle...'
    Push-Location $Root
    try {
        & nsh build -o '.nsh\out'
        if ($LASTEXITCODE -ne 0) { throw "nsh build 失败（exit $LASTEXITCODE）" }
    } finally {
        Pop-Location
    }
    if (-not (Test-Path -LiteralPath $Bundle)) { throw "nsh build 跑完了但没产出 $Bundle" }
    Write-Host "  好了：$Bundle" -ForegroundColor Green
} else {
    Write-Skip '→ bundle 已是最新，跳过。'
}

$hostArgs = @('--bundle', $Bundle, '--name', $appName, '--app-id', $appId)
if ($WindowSize) { $hostArgs += @('--window-size', $WindowSize) }
if ($Trace) { $hostArgs += '--trace' }

Write-Step "→ 启动 $appName（$appId）..."
& $ExePath @hostArgs
exit $LASTEXITCODE
