#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHub } from './hub.js';
import {
  CONFIG_FILE,
  DEFAULT_HOST,
  DEFAULT_PORT,
  MCP_TOKEN_FILE,
  TOKEN_FILE,
  getOrCreateMcpToken,
  getOrCreateToken,
  loadBridgeConfig,
} from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_PATH = path.join(__dirname, 'mcp-server.js');

const args = process.argv.slice(2);
const command = args[0] || 'hub';

function getArgValue(flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return null;
  return args[idx + 1];
}

function buildClientConfigs(port, token) {
  const stdioEntry = (clientName) => ({
    command: 'node',
    args: [MCP_SERVER_PATH, '--client-name', clientName],
  });

  return {
    'claude-desktop': {
      configPath: '%APPDATA%\\Claude\\claude_desktop_config.json',
      json: {
        mcpServers: {
          'antigravity-chrome': stdioEntry('Claude Desktop'),
        },
      },
    },
    'claude-code': {
      command: `claude mcp add --transport stdio antigravity-chrome -- node "${MCP_SERVER_PATH}" --client-name "Claude Code"`,
      httpCommand: `claude mcp add --transport http antigravity-chrome "http://${DEFAULT_HOST}:${port}/mcp" --header "Authorization: Bearer ${token}" --header "X-Agent-Client: Claude Code"`,
    },
    antigravity: {
      configPath: '%USERPROFILE%\\.gemini\\config\\plugins\\antigravity-chrome\\mcp_config.json',
      json: {
        mcpServers: {
          'antigravity-chrome': stdioEntry('Antigravity'),
        },
      },
    },
    cursor: {
      configPath: '%USERPROFILE%\\.cursor\\mcp.json',
      json: {
        mcpServers: {
          'antigravity-chrome': stdioEntry('Cursor'),
        },
      },
    },
    'gemini-cli': {
      configPath: '%USERPROFILE%\\.gemini\\settings.json',
      json: {
        mcpServers: {
          'antigravity-chrome': stdioEntry('Gemini CLI'),
        },
      },
    },
    http: {
      url: `http://${DEFAULT_HOST}:${port}/mcp`,
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Agent-Client': 'Custom Agent',
      },
      restToolEndpoint: `http://${DEFAULT_HOST}:${port}/api/tool`,
    },
  };
}

async function main() {
  if (command === 'token') {
    console.log(getOrCreateToken());
    return;
  }

  if (command === 'mcp-token') {
    console.log(getOrCreateMcpToken());
    return;
  }

  if (command === 'config') {
    const cfg = loadBridgeConfig();
    const port = Number(getArgValue('--port') || cfg.port || DEFAULT_PORT);
    const mcpToken = process.env.ANTIGRAVITY_CHROME_MCP_TOKEN || getOrCreateMcpToken();
    const target = (args[1] || 'all').toLowerCase();
    const all = buildClientConfigs(port, mcpToken);

    if (target === 'all') {
      console.log(JSON.stringify(all, null, 2));
      return;
    }
    if (!all[target]) {
      console.error(
        `Unknown client "${target}". Valid options: all | ${Object.keys(all).join(' | ')}`,
      );
      process.exit(1);
    }
    console.log(JSON.stringify(all[target], null, 2));
    return;
  }

  if (command === 'status') {
    const cfg = loadBridgeConfig();
    const port = Number(getArgValue('--port') || cfg.port || DEFAULT_PORT);
    const token = getOrCreateToken();
    try {
      const res = await fetch(`http://${DEFAULT_HOST}:${port}/api/status`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) {
        console.error(`Hub responded HTTP ${res.status}`);
        process.exit(1);
      }
      const data = await res.json();
      console.log(JSON.stringify(data, null, 2));
    } catch (err) {
      console.error(`Hub is not running on http://${DEFAULT_HOST}:${port} (${err.message})`);
      process.exit(1);
    }
    return;
  }

  if (command === 'hub') {
    const cfg = loadBridgeConfig();
    const port = Number(
      getArgValue('--port') || process.env.ANTIGRAVITY_CHROME_PORT || cfg.port || DEFAULT_PORT,
    );
    const hub = createHub({ host: DEFAULT_HOST, port });

    const info = await hub.start();
    console.log('');
    console.log('Antigravity in Chrome — Multi-Agent Local Bridge Hub');
    console.log('----------------------------------------------------');
    console.log(`Listening:       http://${info.host}:${info.port}`);
    console.log(`WebSocket:       ws://${info.host}:${info.port}/ws`);
    console.log(`HTTP MCP:        http://${info.host}:${info.port}/mcp`);
    console.log(`Extension token: ${info.token}`);
    console.log(`MCP agent token: ${info.mcpToken}`);
    console.log(`Token files:     ${TOKEN_FILE} | ${MCP_TOKEN_FILE}`);
    console.log(`Config file:     ${CONFIG_FILE}`);
    console.log('');
    console.log('Connect any MCP agent (Antigravity, Claude Desktop, Claude Code, Cursor):');
    console.log('  node bridge\\src\\cli.js config');

    const shutdown = async () => {
      await hub.stop();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  console.error(`Unknown command: ${command}. Expected: hub | status | token | config`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
