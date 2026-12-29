$ErrorActionPreference = 'Stop'

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$SourcePlugin = Join-Path $ProjectRoot 'antigravity-plugin'
$McpServerScript = Join-Path $ProjectRoot 'bridge\src\mcp-server.js'
$TargetPlugin = Join-Path $env:USERPROFILE '.gemini\config\plugins\antigravity-chrome'

if (!(Test-Path $McpServerScript)) {
  throw "MCP server script not found at $McpServerScript"
}

Write-Host "Installing Antigravity plugin to: $TargetPlugin"
if (Test-Path $TargetPlugin) {
  Remove-Item -Path $TargetPlugin -Recurse -Force
}
Copy-Item -Path $SourcePlugin -Destination $TargetPlugin -Recurse -Force

$McpConfig = @{
  mcpServers = @{
    'antigravity-chrome' = @{
      command = 'node'
      args    = @($McpServerScript)
    }
  }
} | ConvertTo-Json -Depth 5

Set-Content -Path (Join-Path $TargetPlugin 'mcp_config.json') -Value $McpConfig -Encoding UTF8

Write-Host ""
Write-Host "Installed antigravity-chrome plugin successfully!"
Write-Host "Next steps:"
Write-Host "  1. Start the local bridge hub:  node `"$ProjectRoot\bridge\src\cli.js`" hub"
Write-Host "  2. In Chrome, open chrome://extensions, enable Developer Mode, and click 'Load unpacked' -> `"$ProjectRoot\extension`""
Write-Host "  3. Open the Antigravity Side Panel in Chrome, click Settings (gear), and paste your pairing token."
