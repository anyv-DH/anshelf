# Copyright (c) 2026 安屿动画. Licensed under Apache-2.0; see NOTICE.
[CmdletBinding(DefaultParameterSetName='Tool')]
param(
  [Parameter(Mandatory, ParameterSetName='List')][switch]$List,
  [Parameter(Mandatory, ParameterSetName='Tool')][ValidatePattern('^[a-z][a-z_]{1,63}$')][string]$Tool,
  [Parameter(ParameterSetName='Tool')][string]$Json = '{}',
  [Parameter(ParameterSetName='Tool')][string]$ImportDirectory,
  [string]$Executable,
  [string]$AppDirectory,
  [string]$ProfileDirectory,
  [ValidateRange(5, 900)][int]$TimeoutSeconds = 120
)
$ErrorActionPreference = 'Stop'
if (-not $Executable) { $Executable = Join-Path $PSScriptRoot '..\..\安安素材管理器.exe' }
$Executable = (Get-Item -LiteralPath $Executable).FullName
if (-not $env:LOCALAPPDATA) { throw '找不到 Windows 当前用户的本机应用数据目录。' }
$payload = if ($List) { @{ method = 'tools/list' } } else {
  $parsed = ConvertFrom-Json -InputObject $Json
  $data = @{ method = 'tools/call'; name = $Tool; arguments = $parsed }
  if ($ImportDirectory) { $data.importDirectory = (Get-Item -LiteralPath $ImportDirectory).FullName }
  $data
}
$utf8 = [System.Text.UTF8Encoding]::new($false)
$body = ConvertTo-Json -InputObject $payload -Depth 30 -Compress
if ($utf8.GetByteCount($body) -gt 65536) { throw '本机 Agent 命令过长。' }
$id = [guid]::NewGuid().ToString('D')
$root = Join-Path $env:LOCALAPPDATA 'AnShelf-Agent-Commands'
$dir = Join-Path $root $id
$commandFile = Join-Path $dir 'request.json'
$replyFile = Join-Path $dir 'response.json'
$tempFile = Join-Path $dir 'response.tmp'
$launchArgs = @()
if ($AppDirectory) { $launchArgs += '"' + (Get-Item -LiteralPath $AppDirectory).FullName.TrimEnd('\') + '"' }
if ($ProfileDirectory) { $launchArgs += '--user-data-dir="' + (Get-Item -LiteralPath $ProfileDirectory).FullName.TrimEnd('\') + '"' }
$launchArgs += "--anshelf-agent-command=$id"
try {
  $null = [IO.Directory]::CreateDirectory($dir)
  if (((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      ((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '本机 Agent 命令目录无效。' }
  [IO.File]::WriteAllText($commandFile, $body, $utf8)
  Start-Process -FilePath $Executable -ArgumentList $launchArgs -WindowStyle Normal
  $timer = [Diagnostics.Stopwatch]::StartNew()
  while (-not [IO.File]::Exists($replyFile)) {
    if ($timer.Elapsed.TotalSeconds -ge $TimeoutSeconds) { throw '没有收到素材管理器回执。请检查版本及窗口是否运行。若指令会修改素材，请先查询结果再决定是否重试。' }
    Start-Sleep -Milliseconds 100
  }
  $text = [IO.File]::ReadAllText($replyFile, $utf8)
  $response = ConvertFrom-Json -InputObject $text
  if (-not $response.ok) { throw $response.error }
  $text
} finally {
  foreach ($file in @($commandFile, $replyFile, $tempFile)) { Remove-Item -LiteralPath $file -ErrorAction SilentlyContinue }
  if ([IO.Directory]::Exists($dir)) { try { [IO.Directory]::Delete($dir, $false) } catch { } }
}
