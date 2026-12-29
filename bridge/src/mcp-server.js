#!/usr/bin/env node
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { handleMcpJsonRpc } from './mcp-protocol.js';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  getOrCreateMcpToken,
  loadBridgeConfig,
} from './security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.join(__dirname, 'cli.js');

const argv = process.argv.slice(2);
function getFlag(flag) {
  const idx = argv.indexOf(flag);
  return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : null;
}

const config = loadBridgeConfig();
const HUB_HOST = process.env.ANTIGRAVITY_CHROME_HOST || DEFAULT_HOST;
const HUB_PORT = Number(process.env.ANTIGRAVITY_CHROME_PORT || config.port || DEFAULT_PORT);
const HUB_TOKEN =
  process.env.ANTIGRAVITY_CHROME_MCP_TOKEN ||
  process.env.ANTIGRAVITY_CHROME_TOKEN ||
  getOrCreateMcpToken();

let clientName =
  getFlag('--client-name') || process.env.ANTIGRAVITY_CHROME_CLIENT_NAME || 'MCP Agent';
let clientVersion = null;

let ws = null;
let wsReadyPromise = null;
const pendingCalls = new Map();

function writeMessage(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

async function isHubHealthy() {
  try {
    const res = await fetch(`http://${HUB_HOST}:${HUB_PORT}/health`, {
      signal: AbortSignal.timeout(1200),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureHubRunning() {
  if (await isHubHealthy()) return;

  if (process.env.ANTIGRAVITY_CHROME_NO_AUTOSTART === '1') {
    throw new Error(
      `Local Antigravity Chrome Hub is not running on http://${HUB_HOST}:${HUB_PORT}. Start it with "npm run hub".`,
    );
  }

  const child = spawn(process.execPath, [CLI_PATH, 'hub', '--port', String(HUB_PORT)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();

  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    if (await isHubHealthy()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out starting local Antigravity Chrome Hub on port ${HUB_PORT}.`);
}

function sendClientHello(socket) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  socket.send(
    JSON.stringify({
      type: 'client_hello',
      name: clientName,
      version: clientVersion,
    }),
  );
}

async function getHubSocket() {
  if (ws && ws.readyState === WebSocket.OPEN) return ws;
  if (wsReadyPromise) return wsReadyPromise;

  wsReadyPromise = (async () => {
    await ensureHubRunning();
    return await new Promise((resolve, reject) => {
      // Authenticate via first-frame WS handshake — no token in URL query string (SEC-08)
      const url = `ws://${HUB_HOST}:${HUB_PORT}/ws`;
      const socket = new WebSocket(url);
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          socket.close();
        } catch {
          // ignore
        }
        reject(new Error('Timed out connecting MCP server to local Antigravity Chrome Hub.'));
      }, 5000);

      socket.addEventListener('open', () => {
        socket.send(
          JSON.stringify({
            type: 'auth',
            role: 'mcp',
            token: HUB_TOKEN,
            client: clientName,
          }),
        );
      });

      socket.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (msg.type === 'auth_ok' && !settled) {
          settled = true;
          clearTimeout(timer);
          ws = socket;
          sendClientHello(socket);
          resolve(socket);
          return;
        }
        if (msg.type === 'tool_result' && pendingCalls.has(msg.id)) {
          const p = pendingCalls.get(msg.id);
          pendingCalls.delete(msg.id);
          if (msg.ok) p.resolve(msg.result);
          else p.reject(new Error(msg.error || 'Tool call failed'));
        }
      });

      socket.addEventListener('close', (evt) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Hub closed MCP connection (${evt.code}: ${evt.reason || 'unauthorized'})`));
        }
        if (ws === socket) ws = null;
        for (const [, p] of pendingCalls) {
          p.reject(new Error('Disconnected from local Antigravity Chrome Hub.'));
        }
        pendingCalls.clear();
      });

      socket.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error('WebSocket error connecting to local Antigravity Chrome Hub.'));
        }
      });
    });
  })().finally(() => {
    wsReadyPromise = null;
  });

  return wsReadyPromise;
}

async function callHubTool(name, args) {
  const socket = await getHubSocket();
  const id = crypto.randomUUID();

  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(id);
      reject(new Error(`Timed out waiting for Chrome tool "${name}".`));
    }, 100_000);

    pendingCalls.set(id, {
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });

    socket.send(JSON.stringify({ type: 'tool_call', id, name, args, clientName }));
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  handleMcpJsonRpc(req, {
    onInitialize: (clientInfo) => {
      if (clientInfo?.name && !getFlag('--client-name') && !process.env.ANTIGRAVITY_CHROME_CLIENT_NAME) {
        clientName = String(clientInfo.name);
      }
      if (clientInfo?.version) clientVersion = String(clientInfo.version);
      if (ws && ws.readyState === WebSocket.OPEN) {
        sendClientHello(ws);
      }
    },
    executeTool: (name, args) => callHubTool(name, args),
  })
    .then((resp) => {
      if (resp !== null) writeMessage(resp);
    })
    .catch((err) => {
      if (req.id !== undefined) {
        writeMessage({
          jsonrpc: '2.0',
          id: req.id,
          error: { code: -32603, message: err.message || 'Internal error' },
        });
      }
    });
});

rl.on('close', () => {
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
  process.exit(0);
});
