param(
  [ValidateSet('all', 'antigravity', 'claude-desktop', 'claude-code', 'cursor', 'gemini-cli')]
  [string]$Client = 'all',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$McpServerScript = Join-Path $ProjectRoot 'bridge\src\mcp-server.js'
$SourcePlugin = Join-Path $ProjectRoot 'antigravity-plugin'

if (!(Test-Path $McpServerScript)) {
  throw "MCP server script not found at $McpServerScript"
}

function Merge-McpJsonFile {
  param(
    [string]$FilePath,
    [string]$ClientLabel
  )
  if ($DryRun) {
    Write-Host "[DryRun] Would update $FilePath with antigravity-chrome ($ClientLabel)"
    return
  }

  $parent = Split-Path -Parent $FilePath
  $entry = [ordered]@{
    command = 'node'
    args    = @($McpServerScript, '--client-name', $ClientLabel)
  }

  $doc = [ordered]@{}
  if (Test-Path $FilePath) {
    $raw = Get-Content -Path $FilePath -Raw -Encoding UTF8
    if ($raw.Trim()) {
      $parsed = $raw | ConvertFrom-Json
      foreach ($prop in $parsed.PSObject.Properties) {
        $doc[$prop.Name] = $prop.Value
      }
    }
  }

  $servers = [ordered]@{}
  if ($doc.Contains('mcpServers') -and $doc['mcpServers']) {
    foreach ($prop in $doc['mcpServers'].PSObject.Properties) {
      $servers[$prop.Name] = $prop.Value
    }
  }
  $servers['antigravity-chrome'] = $entry
  $doc['mcpServers'] = $servers

  if (!(Test-Path $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }
  if (Test-Path $FilePath) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backup = "$FilePath.bak.$stamp"
    Copy-Item -Path $FilePath -Destination $backup -Force
    Write-Host "Backed up existing config -> $backup"
  }

  $json = $doc | ConvertTo-Json -Depth 10
  Set-Content -Path $FilePath -Value $json -Encoding UTF8
  Write-Host "Configured $ClientLabel -> $FilePath"
}

function Install-AntigravityPlugin {
  $target = Join-Path $env:USERPROFILE '.gemini\config\plugins\antigravity-chrome'
  if ($DryRun) {
    Write-Host "[DryRun] Would install Antigravity plugin -> $target"
    return
  }
  if (Test-Path $target) {
    Remove-Item -Path $target -Recurse -Force
  }
  Copy-Item -Path $SourcePlugin -Destination $target -Recurse -Force
  $mcpCfg = @{
    mcpServers = @{
      'antigravity-chrome' = @{
        command = 'node'
        args    = @($McpServerScript, '--client-name', 'Antigravity')
      }
    }
  } | ConvertTo-Json -Depth 5
  Set-Content -Path (Join-Path $target 'mcp_config.json') -Value $mcpCfg -Encoding UTF8
  Write-Host "Installed Antigravity plugin -> $target"
}

function Install-ClaudeCode {
  $claudeCmd = Get-Command claude -ErrorAction SilentlyContinue
  if ($claudeCmd) {
    if ($DryRun) {
      Write-Host "[DryRun] Would run: claude mcp add --transport stdio antigravity-chrome -- node `"$McpServerScript`" --client-name `"Claude Code`""
      return
    }
    & claude mcp add --transport stdio antigravity-chrome -- node $McpServerScript --client-name "Claude Code"
    Write-Host "Registered antigravity-chrome with Claude Code CLI."
  } else {
    $claudeJson = Join-Path $env:USERPROFILE '.claude.json'
    Merge-McpJsonFile -FilePath $claudeJson -ClientLabel 'Claude Code'
  }
}

$targets = if ($Client -eq 'all') {
  @('antigravity', 'claude-desktop', 'claude-code', 'cursor', 'gemini-cli')
} else {
  @($Client)
}

foreach ($t in $targets) {
  switch ($t) {
    'antigravity' { Install-AntigravityPlugin }
    'claude-desktop' {
      $path = Join-Path $env:APPDATA 'Claude\claude_desktop_config.json'
      Merge-McpJsonFile -FilePath $path -ClientLabel 'Claude Desktop'
    }
    'claude-code' { Install-ClaudeCode }
    'cursor' {
      $path = Join-Path $env:USERPROFILE '.cursor\mcp.json'
      Merge-McpJsonFile -FilePath $path -ClientLabel 'Cursor'
    }
    'gemini-cli' {
      $path = Join-Path $env:USERPROFILE '.gemini\settings.json'
      Merge-McpJsonFile -FilePath $path -ClientLabel 'Gemini CLI'
    }
  }
}

Write-Host ""
Write-Host "Done! Restart the configured app(s) if already open, keep Chrome open with the extension loaded, and call chrome_status to verify."
