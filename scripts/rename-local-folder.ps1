# 把本地仓库目录 dsh-leinao 改成 dsh-personality，并同步 DSH profile 里的链接。
# 前提：先完全退出 DSH（目录被运行中的进程占用时改不了）。
# 用法：关掉 DSH 后，在 PowerShell 里执行
#   powershell -ExecutionPolicy Bypass -File D:\01_Code\github\dsh-leinao\scripts\rename-local-folder.ps1

$ErrorActionPreference = 'Stop'
$old = 'D:\01_Code\github\dsh-leinao'
$new = 'D:\01_Code\github\dsh-personality'
$profile = 'C:\Users\anwen\.dsh\profiles\desktop'

# 当前终端如果停在旧目录里，会把这个目录锁住，先挪到别处。
Set-Location -LiteralPath $env:USERPROFILE

if (-not (Test-Path -LiteralPath $old)) { throw "找不到目录：$old" }
if (Test-Path -LiteralPath $new) { throw "目标目录已存在：$new" }

$running = @()
try {
  $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*DeepSeek Harness*' })
} catch { }
if ($running.Count -gt 0) {
  throw "DSH 还在运行（$($running[0].ProcessName)）。请先用托盘/任务管理器完全退出 DSH，再到普通 PowerShell 里运行本脚本。"
}

try {
  Rename-Item -LiteralPath $old -NewName 'dsh-personality'
} catch {
  throw "改名失败：目录仍被占用（DSH 会话、终端或其他程序停在里面）。请完全退出 DSH 后重试。原始错误：$($_.Exception.Message)"
}
Write-Host "目录已改名：$new"

$link = Join-Path $profile 'node_modules\dsh-personality'
if (Test-Path -LiteralPath $link) { cmd /c rmdir "$link" | Out-Null }
cmd /c mklink /J "$link" "$new" | Out-Null
Write-Host "链接已重建：$link"

foreach ($name in @('package.json', 'pnpm-lock.yaml')) {
  $file = Join-Path $profile $name
  if (-not (Test-Path -LiteralPath $file)) { continue }
  $text = Get-Content -LiteralPath $file -Raw
  $text = $text -replace [regex]::Escape('D:/01_Code/github/dsh-leinao'), 'D:/01_Code/github/dsh-personality'
  $text = $text -replace [regex]::Escape('D:\01_Code\github\dsh-leinao'), 'D:\01_Code\github\dsh-personality'
  Set-Content -LiteralPath $file -Value $text -NoNewline -Encoding utf8
}

Write-Host '完成。重新打开 DSH 即可。'
