# 把本地仓库目录 dsh-leinao 改成 dsh-personality，并同步 DSH profile 里的链接。
# 前提：先完全退出 DSH（目录被运行中的进程占用时改不了）。
# 用法：关掉 DSH 后，在 PowerShell 里执行
#   powershell -ExecutionPolicy Bypass -File D:\01_Code\github\dsh-leinao\scripts\rename-local-folder.ps1

$ErrorActionPreference = 'Stop'
$old = 'D:\01_Code\github\dsh-leinao'
$new = 'D:\01_Code\github\dsh-personality'
$profile = 'C:\Users\anwen\.dsh\profiles\desktop'

if (-not (Test-Path -LiteralPath $old)) { throw "找不到目录：$old" }
if (Test-Path -LiteralPath $new) { throw "目标目录已存在：$new" }

Rename-Item -LiteralPath $old -NewName 'dsh-personality'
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
