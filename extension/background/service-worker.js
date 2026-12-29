import { detachAllTabs, executeToolInChrome, inspectActionTarget } from './cdp-driver.js';

const DEFAULT_PORT = 47821;
const KEEPALIVE_ALARM = 'agy-hub-keepalive';

let ws = null;
let reconnectTimer = null;
let heartbeatTimer = null;
let reconnectDelayMs = 1500;
let sidePanelPort = null;
let settingsLoadedPromise = null;

let state = {
  connected: false,
  hubPort: DEFAULT_PORT,
  hubToken: '',
  hubVersion: null,
  permissionMode: 'ask_risky',
  mcpClientCount: 0,
  mcpClients: [],
  backends: null,
  resolvedBackend: 'none',
  config: null,
  contextTabIds: [],
  pendingApprovals: [],
  screenTainted: false,
  injectionAlert: null,
  lastError: null,
};

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(() => {});

function ensureKeepaliveAlarm() {
  chrome.alarms.get(KEEPALIVE_ALARM, (existing) => {
    if (!existing) {
      chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
    }
  });
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'ping' }));
    } else {
      stopHeartbeat();
    }
  }, 20000);
}

async function ensureSettingsLoaded() {
  if (!settingsLoadedPromise) {
    settingsLoadedPromise = loadStoredSettings();
  }
  await settingsLoadedPromise;
}

async function ensureConnected() {
  await ensureSettingsLoaded();
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'ping' }));
  } else if (state.hubToken) {
    connectToHub();
  }
}

ensureKeepaliveAlarm();

chrome.runtime.onInstalled.addListener(() => {
  ensureKeepaliveAlarm();
  ensureConnected();
});

chrome.runtime.onStartup.addListener(() => {
  ensureKeepaliveAlarm();
  ensureConnected();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    ensureConnected();
  }
});

async function loadStoredSettings() {
  const stored = await chrome.storage.local.get(['hubPort', 'hubToken', 'contextTabIds']);
  state.hubPort = Number(stored.hubPort) || DEFAULT_PORT;
  state.hubToken = stored.hubToken || '';
  state.contextTabIds = Array.isArray(stored.contextTabIds) ? stored.contextTabIds : [];
}

function pushToPanel(msg) {
  if (!sidePanelPort) return;
  try {
    sidePanelPort.postMessage(msg);
  } catch {
    sidePanelPort = null;
  }
}

function updateBadge() {
  if (state.pendingApprovals.length > 0) {
    chrome.action.setBadgeText({ text: String(state.pendingApprovals.length) });
    chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
  } else if (state.connected) {
    chrome.action.setBadgeText({ text: '' });
  } else {
    chrome.action.setBadgeText({ text: 'OFF' });
    chrome.action.setBadgeBackgroundColor({ color: '#64748b' });
  }
}

function broadcastState() {
  updateBadge();
  pushToPanel({ type: 'state', state });
}

function scheduleReconnect() {
  if (reconnectTimer || !state.hubToken) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToHub();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(reconnectDelayMs * 1.5, 10000);
}

function connectToHub() {
  if (!state.hubToken) {
    state.connected = false;
    state.lastError = 'Pairing token required. Run `npm run hub` and paste the token in Settings.';
    broadcastState();
    return;
  }

  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  // Authenticate via first-frame WS handshake — no token in URL query string (SEC-08)
  const url = `ws://127.0.0.1:${state.hubPort}/ws`;
  try {
    ws = new WebSocket(url);
  } catch (err) {
    state.lastError = err.message;
    scheduleReconnect();
    broadcastState();
    return;
  }

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'auth', role: 'extension', token: state.hubToken }));
    reconnectDelayMs = 1500;
    state.connected = true;
    state.lastError = null;
    startHeartbeat();
    broadcastState();
  });

  ws.addEventListener('message', async (event) => {
    let msg;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    await handleHubMessage(msg);
  });

  ws.addEventListener('close', (evt) => {
    stopHeartbeat();
    ws = null;
    state.connected = false;
    state.pendingApprovals = [];
    if (evt.code === 1006 || evt.code === 1008) {
      state.lastError = 'Disconnected from local Hub (check that `npm run hub` is running and token matches).';
    }
    broadcastState();
    scheduleReconnect();
  });

  ws.addEventListener('error', () => {
    state.lastError = `Cannot reach local Hub on ws://127.0.0.1:${state.hubPort}`;
    broadcastState();
  });
}

function sendToHub(msg) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(msg));
  return true;
}

async function handleHubMessage(msg) {
  switch (msg.type) {
    case 'welcome':
    case 'hub_status':
      state.hubVersion = msg.version || state.hubVersion;
      state.permissionMode = msg.permissionMode || state.permissionMode;
      state.mcpClientCount = msg.mcpClientCount ?? state.mcpClientCount;
      if (Array.isArray(msg.mcpClients)) state.mcpClients = msg.mcpClients;
      if (typeof msg.screenTainted === 'boolean') state.screenTainted = msg.screenTainted;
      if (msg.injectionAlert !== undefined) state.injectionAlert = msg.injectionAlert;
      if (msg.config) state.config = msg.config;
      if (msg.backends) state.backends = msg.backends;
      if (msg.resolvedBackend) state.resolvedBackend = msg.resolvedBackend;
      broadcastState();
      break;

    case 'config_updated':
      state.config = msg.config;
      state.backends = msg.backends;
      state.resolvedBackend = msg.resolvedBackend;
      if (msg.config?.permissionMode) state.permissionMode = msg.config.permissionMode;
      broadcastState();
      pushToPanel({ type: 'toast', message: 'Settings saved' });
      break;

    case 'approval_request':
      state.pendingApprovals.push({
        approvalId: msg.approvalId,
        toolName: msg.toolName,
        args: msg.args,
        risk: msg.risk,
        source: msg.source,
        clientName: msg.clientName || null,
        verifiedTarget: msg.verifiedTarget || null,
        injectionAlert: msg.injectionAlert || null,
        ts: Date.now(),
      });
      broadcastState();
      break;

    case 'inspect_target': {
      try {
        const result = await inspectActionTarget(msg.toolName, msg.args || {}, {
          contextTabIds: state.contextTabIds,
        });
        sendToHub({
          type: 'inspect_target_response',
          requestId: msg.requestId,
          ok: true,
          result,
        });
      } catch (err) {
        sendToHub({
          type: 'inspect_target_response',
          requestId: msg.requestId,
          ok: false,
          error: err.message || String(err),
        });
      }
      break;
    }

    case 'tool_request': {
      try {
        const result = await executeToolInChrome(msg.toolName, msg.args || {}, {
          contextTabIds: state.contextTabIds,
        });
        sendToHub({
          type: 'tool_response',
          requestId: msg.requestId,
          ok: true,
          result,
        });
      } catch (err) {
        sendToHub({
          type: 'tool_response',
          requestId: msg.requestId,
          ok: false,
          error: err.message || String(err),
        });
      }
      break;
    }

    case 'chat_start':
    case 'chat_thought':
    case 'chat_delta':
    case 'chat_tool_call':
    case 'chat_tool_result':
    case 'chat_done':
    case 'chat_error':
    case 'chat_cancelled':
    case 'chat_reset_ok':
    case 'external_tool_activity':
      pushToPanel(msg);
      break;

    default:
      break;
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'sidepanel') return;
  sidePanelPort = port;
  port.postMessage({ type: 'state', state });

  port.onMessage.addListener(async (msg) => {
    switch (msg.type) {
      case 'get_state':
        port.postMessage({ type: 'state', state });
        break;

      case 'save_connection': {
        state.hubPort = Number(msg.hubPort) || DEFAULT_PORT;
        state.hubToken = String(msg.hubToken || '').trim();
        await chrome.storage.local.set({ hubPort: state.hubPort, hubToken: state.hubToken });
        if (ws) {
          try {
            ws.close(1000, 'Reconnecting with new settings');
          } catch {
            // ignore
          }
          ws = null;
        }
        connectToHub();
        break;
      }

      case 'set_permission_mode':
        state.permissionMode = msg.permissionMode;
        sendToHub({ type: 'set_permission_mode', permissionMode: msg.permissionMode });
        broadcastState();
        break;

      case 'config_update':
        sendToHub({ type: 'config_update', patch: msg.patch });
        break;

      case 'approval_decision':
        state.pendingApprovals = state.pendingApprovals.filter((a) => a.approvalId !== msg.approvalId);
        sendToHub({
          type: 'approval_response',
          approvalId: msg.approvalId,
          approved: Boolean(msg.approved),
          rememberMode: msg.rememberMode || null,
        });
        broadcastState();
        break;

      case 'set_context_tabs':
        state.contextTabIds = Array.isArray(msg.tabIds) ? msg.tabIds : [];
        await chrome.storage.local.set({ contextTabIds: state.contextTabIds });
        broadcastState();
        break;

      case 'chat_send': {
        const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        const allTabs = await chrome.tabs.query({});
        const contextSet = new Set(state.contextTabIds);
        const contextTabs = allTabs
          .filter((t) => contextSet.has(t.id))
          .map((t) => ({ id: t.id, title: t.title || '', url: t.url || '' }));

        const ok = sendToHub({
          type: 'chat_send',
          sessionId: msg.sessionId || 'default',
          prompt: msg.prompt,
          activeTab: activeTab
            ? { id: activeTab.id, title: activeTab.title || '', url: activeTab.url || '' }
            : null,
          contextTabs,
        });
        if (!ok) {
          pushToPanel({
            type: 'chat_error',
            sessionId: msg.sessionId || 'default',
            error: 'Not connected to the local Antigravity Hub. Start `npm run hub` and check Settings.',
          });
        }
        break;
      }

      case 'chat_cancel':
        sendToHub({ type: 'chat_cancel', sessionId: msg.sessionId || 'default' });
        await detachAllTabs();
        break;

      case 'chat_reset':
        sendToHub({ type: 'chat_reset', sessionId: msg.sessionId || 'default' });
        break;

      case 'detach_all':
        await detachAllTabs();
        pushToPanel({ type: 'toast', message: 'Detached debugger from all tabs' });
        break;

      default:
        break;
    }
  });

  port.onDisconnect.addListener(() => {
    if (sidePanelPort === port) sidePanelPort = null;
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'AGY_EMERGENCY_STOP') {
    sendToHub({ type: 'chat_cancel', sessionId: 'default' });
    state.pendingApprovals = [];
    detachAllTabs().then(() => {
      broadcastState();
      pushToPanel({ type: 'chat_cancelled', sessionId: 'default' });
      sendResponse({ ok: true });
    });
    return true;
  }
  return false;
});

ensureSettingsLoaded().then(() => {
  if (state.hubToken) connectToHub();
  broadcastState();
});
