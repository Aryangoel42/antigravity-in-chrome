import crypto from 'node:crypto';
import http from 'node:http';
import { attachWebSocketServer } from './ws-server.js';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  classifyActionRisk,
  detectPromptInjectionSignals,
  getOrCreateMcpToken,
  getOrCreateToken,
  isAllowedOrigin,
  isValidLocalHostHeader,
  loadBridgeConfig,
  saveBridgeConfig,
  shouldRequireApproval,
  timingSafeTokenEqual,
} from './security.js';
import { AgentSessionManager, detectBackends, resolveBackend } from './agent-runner.js';
import { listLocalFolder, resolveUploadFiles } from './local-files.js';
import { handleMcpJsonRpc } from './mcp-protocol.js';
import { BROWSER_TOOLS, TOOL_BY_NAME } from './tools-schema.js';

export const HUB_VERSION = '1.2.0';

const SCREEN_READ_TOOLS = new Set([
  'chrome_get_page_snapshot',
  'chrome_take_screenshot',
  'chrome_get_console_logs',
  'chrome_get_network_requests',
  'chrome_evaluate_js',
]);

const TARGET_BOUND_MUTATIONS = new Set([
  'chrome_click',
  'chrome_type',
  'chrome_select_option',
  'chrome_upload_file',
  'chrome_evaluate_js',
  'chrome_navigate',
  'chrome_close_tab',
]);

export function createHub({
  host = DEFAULT_HOST,
  port,
  token,
  mcpToken,
  configOverride = null,
} = {}) {
  const resolvedExtensionToken = token ?? getOrCreateToken();
  const resolvedMcpToken = mcpToken ?? (token ? token : getOrCreateMcpToken());
  let config = configOverride ? { ...loadBridgeConfig(), ...configOverride } : loadBridgeConfig();
  const listenPort = port ?? config.port ?? DEFAULT_PORT;

  let extensionConn = null;
  let extensionInfo = null;
  const mcpClients = new Map(); // WsConnection -> { id, name, version, connectedAt }
  const httpMcpSessions = new Map(); // sessionId -> { name, version, lastSeen, connectedAt }
  const pendingExtensionCalls = new Map();
  const pendingApprovals = new Map();

  // Screen prompt-injection taint state (deterministic defense against negative prompts on screen)
  let screenTainted = false;
  let injectionAlert = null; // { matches: string[], url: string, toolName: string, ts: number }

  let mutationTail = Promise.resolve();
  function enqueueMutation(fn) {
    const run = mutationTail.then(fn, fn);
    mutationTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  const agentManager = new AgentSessionManager({
    executeTool: (toolName, args, meta) =>
      executeChromeTool(toolName, args, { ...meta, clientName: 'Side Panel' }),
    getConfig: () => config,
  });

  function actualPort() {
    const addr = httpServer.address();
    return typeof addr === 'object' && addr ? addr.port : listenPort;
  }

  function listConnectedMcpClients() {
    const out = [];
    for (const meta of mcpClients.values()) {
      out.push({
        name: meta.name,
        version: meta.version,
        transport: 'stdio',
        connectedAt: meta.connectedAt,
      });
    }
    const cutoff = Date.now() - 15 * 60_000;
    for (const [sid, s] of httpMcpSessions.entries()) {
      if (s.lastSeen < cutoff) {
        httpMcpSessions.delete(sid);
        continue;
      }
      out.push({
        name: s.name,
        version: s.version,
        transport: 'http',
        connectedAt: s.connectedAt,
      });
    }
    return out;
  }

  function sendToExtension(msg) {
    if (!extensionConn || extensionConn.readyState !== 1) return false;
    return extensionConn.sendJson(msg);
  }

  function broadcastMcpStatus() {
    const connected = listConnectedMcpClients();
    sendToExtension({
      type: 'hub_status',
      extensionConnected: Boolean(extensionConn && extensionConn.readyState === 1),
      mcpClientCount: connected.length,
      mcpClients: connected,
      permissionMode: config.permissionMode,
      backends: detectBackends(config),
      resolvedBackend: resolveBackend(config).selected,
      screenTainted,
      injectionAlert,
      version: HUB_VERSION,
    });
  }

  function callExtensionRpc(payload, timeoutMs = 15_000) {
    return new Promise((resolve, reject) => {
      if (!extensionConn || extensionConn.readyState !== 1) {
        reject(new Error('Chrome extension is not connected.'));
        return;
      }
      const requestId = crypto.randomUUID();
      const timer = setTimeout(() => {
        pendingExtensionCalls.delete(requestId);
        reject(new Error(`Timed out waiting for Chrome extension (${payload.type}).`));
      }, timeoutMs);

      pendingExtensionCalls.set(requestId, {
        resolve: (val) => {
          clearTimeout(timer);
          pendingExtensionCalls.delete(requestId);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          pendingExtensionCalls.delete(requestId);
          reject(err);
        },
      });

      const sent = sendToExtension({ ...payload, requestId });
      if (!sent) {
        clearTimeout(timer);
        pendingExtensionCalls.delete(requestId);
        reject(new Error('Failed to send message to Chrome extension.'));
      }
    });
  }

  function requestApprovalFromExtension({ toolName, args, risk, source, clientName, verifiedTarget }) {
    return new Promise((resolve, reject) => {
      if (!extensionConn || extensionConn.readyState !== 1) {
        reject(new Error('Chrome extension disconnected while awaiting approval.'));
        return;
      }
      const approvalId = crypto.randomUUID();
      const timeout = setTimeout(() => {
        pendingApprovals.delete(approvalId);
        reject(new Error(`Approval timed out after 90s for "${toolName}".`));
      }, 90_000);

      pendingApprovals.set(approvalId, {
        resolve: (approved, rememberMode) => {
          clearTimeout(timeout);
          pendingApprovals.delete(approvalId);
          if (rememberMode && ['ask_all', 'ask_risky', 'auto'].includes(rememberMode)) {
            config = configOverride
              ? { ...config, permissionMode: rememberMode }
              : saveBridgeConfig({ permissionMode: rememberMode });
            broadcastMcpStatus();
          }
          resolve(approved);
        },
        reject: (err) => {
          clearTimeout(timeout);
          pendingApprovals.delete(approvalId);
          reject(err);
        },
      });

      sendToExtension({
        type: 'approval_request',
        approvalId,
        toolName,
        args,
        risk,
        source,
        clientName: clientName || (source === 'sidepanel' ? 'Side Panel' : 'External Agent'),
        verifiedTarget: verifiedTarget || null,
        injectionAlert,
      });
    });
  }

  async function executeChromeTool(
    toolName,
    args = {},
    { source = 'mcp', sessionId = null, clientName = null } = {},
  ) {
    const def = TOOL_BY_NAME.get(toolName);
    if (!def) {
      throw new Error(`Unknown browser tool: "${toolName}"`);
    }

    const caller = clientName || (source === 'sidepanel' ? 'Side Panel' : 'External Agent');

    if (toolName === 'chrome_status') {
      return {
        hubVersion: HUB_VERSION,
        extensionConnected: Boolean(extensionConn && extensionConn.readyState === 1),
        permissionMode: config.permissionMode,
        screenTainted,
        injectionGuardTriggered: Boolean(injectionAlert),
        mcpClients: listConnectedMcpClients(),
        allowedUploadDirs: Array.isArray(config.allowedUploadDirs) ? config.allowedUploadDirs : [],
        tip:
          extensionConn && extensionConn.readyState === 1
            ? 'Chrome is connected and ready.'
            : 'Open Chrome, ensure "Antigravity in Chrome" extension is loaded, and paste your pairing token in Side Panel Settings.',
      };
    }

    if (toolName === 'local_list_folder') {
      const risk = classifyActionRisk(toolName, args, {
        allowedUploadDirs: config.allowedUploadDirs,
        screenTainted,
        injectionDetected: Boolean(injectionAlert),
      });
      const needsApproval = shouldRequireApproval(config.permissionMode, risk.level, {
        screenTainted,
        injectionDetected: Boolean(injectionAlert),
      });
      if (needsApproval) {
        // Fail closed if extension is disconnected (SEC-04)
        if (!extensionConn || extensionConn.readyState !== 1) {
          throw new Error(
            'Approval required for local_list_folder, but Chrome extension is disconnected. Connect Chrome or add the folder to Allowed Local Upload Folders.',
          );
        }
        const approved = await requestApprovalFromExtension({
          toolName,
          args,
          risk,
          source,
          clientName: caller,
        });
        if (!approved) {
          throw new Error(`User denied permission to run "${toolName}".`);
        }
      }
      return listLocalFolder(args, { allowedDirs: config.allowedUploadDirs });
    }

    const run = async () => {
      if (!extensionConn || extensionConn.readyState !== 1) {
        throw new Error(
          'Chrome extension is not connected to the local Antigravity bridge. Open Google Chrome, ensure "Antigravity in Chrome" is loaded and enabled, and open the Side Panel to verify connection.',
        );
      }

      // 1. Pre-flight target inspection (verified tabId, origin, URL, real DOM label) — SEC-05 & SEC-06
      let observedTarget = null;
      if (TARGET_BOUND_MUTATIONS.has(toolName) || SCREEN_READ_TOOLS.has(toolName)) {
        try {
          observedTarget = await callExtensionRpc(
            { type: 'inspect_target', toolName, args },
            8_000,
          );
        } catch {
          // Non-fatal fallback for lightweight mock clients in tests; real extension always responds
          observedTarget = null;
        }
      }

      // 2. Cross-tab read scope guard (SEC-06): block silent background-tab snooping
      if (
        SCREEN_READ_TOOLS.has(toolName) &&
        config.restrictReadsToActiveOrPinned !== false &&
        observedTarget &&
        observedTarget.isActiveOrPinned === false
      ) {
        const readRisk = {
          level: 'high',
          reason: `Cross-tab read guard: "${caller}" requested reading unpinned background tab (${observedTarget.origin || observedTarget.url}).`,
        };
        const approved = await requestApprovalFromExtension({
          toolName,
          args: { tabId: observedTarget.tabId, url: observedTarget.url, title: observedTarget.title },
          risk: readRisk,
          source,
          clientName: caller,
          verifiedTarget: observedTarget,
        });
        if (!approved) {
          throw new Error(`User denied cross-tab read on "${observedTarget.url}".`);
        }
      }

      let dispatchArgs = { ...args };
      let approvalArgs = { ...args };
      let riskContext = {
        allowedUploadDirs: config.allowedUploadDirs,
        observedTarget,
        screenTainted,
        injectionDetected: Boolean(injectionAlert),
      };

      if (toolName === 'chrome_upload_file') {
        if (
          config.permissionMode === 'auto' &&
          (!Array.isArray(config.allowedUploadDirs) || config.allowedUploadDirs.length === 0)
        ) {
          throw new Error(
            'Refused chrome_upload_file in Autonomous mode because no Allowed Local Upload Folders are configured. Configure Allowed Local Upload Folders in Settings or switch to Ask Risky.',
          );
        }
        const resolved = resolveUploadFiles(args, { allowedDirs: config.allowedUploadDirs });
        riskContext = {
          ...riskContext,
          uploadSummary: { count: resolved.count, totalHuman: resolved.totalHuman },
        };
        approvalArgs = {
          tabId: observedTarget?.tabId ?? args.tabId,
          targetUrl: observedTarget?.url,
          ref: args.ref,
          selector: args.selector,
          fileCount: resolved.count,
          totalSize: resolved.totalHuman,
          files: resolved.files.map((f) => `${f.name} (${f.sizeHuman}) — ${f.path}`),
        };
        dispatchArgs = {
          tabId: observedTarget?.tabId ?? args.tabId,
          ref: args.ref,
          selector: args.selector,
          inputIndex: args.inputIndex,
          files: resolved.paths,
          fileDetails: resolved.files,
        };
      }

      const risk = classifyActionRisk(toolName, args, riskContext);
      const needsApproval = shouldRequireApproval(config.permissionMode, risk.level, {
        screenTainted,
        injectionDetected: Boolean(injectionAlert),
      });

      if (needsApproval) {
        const approved = await requestApprovalFromExtension({
          toolName,
          args: approvalArgs,
          risk,
          source,
          clientName: caller,
          verifiedTarget: observedTarget,
        });
        if (!approved) {
          throw new Error(`User denied permission to run "${toolName}".`);
        }
      }

      // Bind execution to the exact tabId + origin verified at approval time (prevents TOCTOU — SEC-05)
      if (observedTarget && TARGET_BOUND_MUTATIONS.has(toolName)) {
        dispatchArgs._expectedTabId = observedTarget.tabId;
        dispatchArgs._expectedOrigin = observedTarget.origin;
      }

      const activityId = crypto.randomUUID();
      if (source !== 'sidepanel') {
        sendToExtension({
          type: 'external_tool_activity',
          phase: 'start',
          requestId: activityId,
          toolName,
          args: approvalArgs,
          risk,
          clientName: caller,
        });
      }

      const timeoutMs = toolName === 'chrome_wait' ? 28_000 : 30_000;
      const result = await callExtensionRpc(
        {
          type: 'tool_request',
          toolName,
          args: dispatchArgs,
          source,
          clientName: caller,
          sessionId,
        },
        timeoutMs,
      ).catch((err) => {
        if (source !== 'sidepanel') {
          sendToExtension({
            type: 'external_tool_activity',
            phase: 'error',
            requestId: activityId,
            toolName,
            clientName: caller,
            error: err.message,
          });
        }
        throw err;
      });

      if (source !== 'sidepanel') {
        sendToExtension({
          type: 'external_tool_activity',
          phase: 'done',
          requestId: activityId,
          toolName,
          clientName: caller,
        });
      }

      // Update screen taint & scan returned screen content for indirect prompt-injection attempts
      if (SCREEN_READ_TOOLS.has(toolName)) {
        screenTainted = true;
        const scanTarget = result && result._imageBase64 ? { ...result, _imageBase64: '[image]' } : result;
        const scan = detectPromptInjectionSignals(scanTarget);
        if (scan.detected) {
          injectionAlert = {
            detected: true,
            matches: scan.matches,
            url: result?.url || observedTarget?.url || '',
            toolName,
            ts: Date.now(),
          };
          broadcastMcpStatus();
        }
      }

      return result;
    };

    return def.risk === 'read' ? run() : enqueueMutation(run);
  }

  function extractHeaderToken(req) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) return authHeader.slice(7).trim();
    if (req.headers['x-antigravity-token']) return String(req.headers['x-antigravity-token']).trim();
    return '';
  }

  function isExtensionAuth(provided) {
    return timingSafeTokenEqual(provided, resolvedExtensionToken);
  }

  function isMcpOrExtensionAuth(provided) {
    return (
      timingSafeTokenEqual(provided, resolvedMcpToken) ||
      timingSafeTokenEqual(provided, resolvedExtensionToken)
    );
  }

  const httpServer = http.createServer(async (req, res) => {
    const portNow = actualPort();

    // Anti-DNS-rebinding Host header check (SEC-07)
    if (!isValidLocalHostHeader(req.headers.host, portNow)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Forbidden Host header' }));
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${host}:${portNow}`);
    const origin = req.headers.origin;

    if (origin && !isAllowedOrigin(origin, config.allowedExtensionOrigin)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Origin not allowed' }));
      return;
    }

    const corsHeaders = origin
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Headers':
            'Authorization, Content-Type, X-Antigravity-Token, X-Agent-Client, Mcp-Session-Id',
          'Access-Control-Expose-Headers': 'Mcp-Session-Id',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        }
      : {};

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    if (req.method === 'GET' && urlObj.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders });
      res.end(
        JSON.stringify({
          ok: true,
          version: HUB_VERSION,
          port: portNow,
          extensionConnected: Boolean(extensionConn && extensionConn.readyState === 1),
        }),
      );
      return;
    }

    const providedToken = extractHeaderToken(req);
    if (!isMcpOrExtensionAuth(providedToken)) {
      res.writeHead(401, { 'Content-Type': 'application/json', ...corsHeaders });
      res.end(JSON.stringify({ error: 'Unauthorized: invalid or missing bridge token header' }));
      return;
    }

    if (urlObj.pathname === '/mcp') {
      if (req.method === 'DELETE') {
        const sid = req.headers['mcp-session-id'];
        if (sid) {
          httpMcpSessions.delete(String(sid));
          broadcastMcpStatus();
        }
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify({ error: 'Use POST for Streamable HTTP MCP JSON-RPC requests.' }));
        return;
      }

      try {
        const body = await readJsonBody(req);
        let sessionId = req.headers['mcp-session-id'] ? String(req.headers['mcp-session-id']) : null;
        const headerClientName = req.headers['x-agent-client']
          ? String(req.headers['x-agent-client']).trim()
          : null;

        const dispatchOne = async (rpcReq) => {
          const currentSession = sessionId ? httpMcpSessions.get(sessionId) : null;
          if (currentSession) currentSession.lastSeen = Date.now();
          const callerName = headerClientName || currentSession?.name || 'HTTP MCP Agent';

          return await handleMcpJsonRpc(rpcReq, {
            onInitialize: (clientInfo) => {
              if (!sessionId) sessionId = crypto.randomUUID();
              httpMcpSessions.set(sessionId, {
                name: headerClientName || clientInfo?.name || 'HTTP MCP Agent',
                version: clientInfo?.version || null,
                connectedAt: new Date().toISOString(),
                lastSeen: Date.now(),
              });
              broadcastMcpStatus();
            },
            executeTool: (name, args) =>
              executeChromeTool(name, args, {
                source: 'mcp-http',
                clientName: callerName,
              }),
          });
        };

        const responseHeaders = { 'Content-Type': 'application/json', ...corsHeaders };
        if (Array.isArray(body)) {
          const results = [];
          for (const item of body) {
            const out = await dispatchOne(item);
            if (out !== null) results.push(out);
          }
          if (sessionId) responseHeaders['Mcp-Session-Id'] = sessionId;
          if (results.length === 0) {
            res.writeHead(202, responseHeaders);
            res.end();
          } else {
            res.writeHead(200, responseHeaders);
            res.end(JSON.stringify(results));
          }
        } else {
          const out = await dispatchOne(body);
          if (sessionId) responseHeaders['Mcp-Session-Id'] = sessionId;
          if (out === null) {
            res.writeHead(202, responseHeaders);
            res.end();
          } else {
            res.writeHead(200, responseHeaders);
            res.end(JSON.stringify(out));
          }
        }
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: err.message || 'Parse error' },
          }),
        );
      }
      return;
    }

    if (req.method === 'GET' && urlObj.pathname === '/api/status') {
      const backends = detectBackends(config, { force: urlObj.searchParams.get('refresh') === '1' });
      const connected = listConnectedMcpClients();
      res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders });
      res.end(
        JSON.stringify({
          ok: true,
          version: HUB_VERSION,
          extensionConnected: Boolean(extensionConn && extensionConn.readyState === 1),
          extensionInfo,
          mcpClientCount: connected.length,
          mcpClients: connected,
          permissionMode: config.permissionMode,
          screenTainted,
          injectionAlert,
          config: sanitizePublicConfig(config),
          backends,
          resolvedBackend: resolveBackend(config).selected,
          tools: BROWSER_TOOLS.map((t) => ({ name: t.name, risk: t.risk })),
        }),
      );
      return;
    }

    // Admin-only config mutation — rejects MCP-only tokens (SEC-01)
    if (req.method === 'POST' && urlObj.pathname === '/api/config') {
      if (!isExtensionAuth(providedToken)) {
        res.writeHead(403, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify({ ok: false, error: 'Forbidden: admin/extension token required for /api/config' }));
        return;
      }
      try {
        const body = await readJsonBody(req);
        const allowedKeys = [
          'backend',
          'geminiModel',
          'geminiApiKey',
          'permissionMode',
          'allowedUploadDirs',
          'restrictReadsToActiveOrPinned',
        ];
        const patch = {};
        for (const k of allowedKeys) {
          if (body[k] !== undefined) patch[k] = body[k];
        }
        config = configOverride ? { ...config, ...patch } : saveBridgeConfig(patch);
        broadcastMcpStatus();
        res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(
          JSON.stringify({
            ok: true,
            config: sanitizePublicConfig(config),
            backends: detectBackends(config, { force: true }),
            resolvedBackend: resolveBackend(config).selected,
          }),
        );
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (req.method === 'POST' && urlObj.pathname === '/api/tool') {
      try {
        const body = await readJsonBody(req);
        const clientName =
          body.clientName ||
          (req.headers['x-agent-client'] ? String(req.headers['x-agent-client']).trim() : 'REST Agent');
        const result = await executeChromeTool(body.name, body.args || {}, {
          source: body.source || 'http',
          clientName,
        });
        res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify({ ok: true, result }));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  attachWebSocketServer(httpServer, {
    verifyClient: (req) => {
      const portNow = actualPort();
      if (!isValidLocalHostHeader(req.headers.host, portNow)) {
        return { ok: false, status: 403, message: 'Forbidden Host' };
      }
      const origin = req.headers.origin;
      if (origin && !isAllowedOrigin(origin, config.allowedExtensionOrigin)) {
        return { ok: false, status: 403, message: 'Forbidden Origin' };
      }
      return { ok: true };
    },
    onConnection: (conn, req) => {
      conn.on('error', () => {});
      let authedRole = null;

      // Require first-frame auth handshake within 3s (no tokens in WS URL query string — SEC-08)
      const authTimer = setTimeout(() => {
        if (!authedRole) {
          conn.close(1008, 'Authentication timeout');
        }
      }, 3_000);

      const bindExtension = () => {
        if (extensionConn && extensionConn !== conn) {
          extensionConn.close(1000, 'Replaced by newer extension connection');
        }
        extensionConn = conn;
        extensionInfo = {
          connectedAt: new Date().toISOString(),
          origin: req.headers.origin || null,
        };
        if (req.headers.origin && !config.allowedExtensionOrigin && !configOverride) {
          config = saveBridgeConfig({ allowedExtensionOrigin: req.headers.origin });
        }

        const connected = listConnectedMcpClients();
        conn.sendJson({
          type: 'welcome',
          version: HUB_VERSION,
          permissionMode: config.permissionMode,
          config: sanitizePublicConfig(config),
          backends: detectBackends(config),
          resolvedBackend: resolveBackend(config).selected,
          mcpClientCount: connected.length,
          mcpClients: connected,
          screenTainted,
          injectionAlert,
        });

        conn.on('close', () => {
          if (extensionConn === conn) {
            extensionConn = null;
            extensionInfo = null;
            for (const [, p] of pendingExtensionCalls) {
              p.reject(new Error('Chrome extension disconnected.'));
            }
            pendingExtensionCalls.clear();
            for (const [, a] of pendingApprovals) {
              a.reject(new Error('Chrome extension disconnected.'));
            }
            pendingApprovals.clear();
          }
        });
      };

      let mcpClientMeta = null;
      const bindMcp = (clientLabel) => {
        mcpClientMeta = {
          id: crypto.randomUUID(),
          name: String(clientLabel || 'MCP Agent').slice(0, 64),
          version: null,
          connectedAt: new Date().toISOString(),
        };
        mcpClients.set(conn, mcpClientMeta);
        conn.sendJson({ type: 'auth_ok', role: 'mcp' });
        broadcastMcpStatus();

        conn.on('close', () => {
          mcpClients.delete(conn);
          broadcastMcpStatus();
        });
      };

      conn.on('message', async (raw) => {
        let msg;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }

        if (!authedRole) {
          if (msg.type !== 'auth') {
            clearTimeout(authTimer);
            conn.close(1008, 'Expected auth message');
            return;
          }
          clearTimeout(authTimer);
          const requestedRole = msg.role === 'mcp' ? 'mcp' : 'extension';
          if (requestedRole === 'extension') {
            if (!isExtensionAuth(msg.token)) {
              conn.close(1008, 'Unauthorized extension token');
              return;
            }
            authedRole = 'extension';
            bindExtension();
          } else {
            if (!isMcpOrExtensionAuth(msg.token)) {
              conn.close(1008, 'Unauthorized MCP token');
              return;
            }
            authedRole = 'mcp';
            bindMcp(msg.client);
          }
          return;
        }

        if (authedRole === 'extension') {
          handleExtensionMessage(conn, msg);
        } else if (authedRole === 'mcp') {
          if (msg.type === 'client_hello') {
            if (msg.name) mcpClientMeta.name = String(msg.name).slice(0, 64);
            if (msg.version) mcpClientMeta.version = String(msg.version).slice(0, 32);
            broadcastMcpStatus();
          } else if (msg.type === 'tool_call') {
            try {
              const result = await executeChromeTool(msg.name, msg.args || {}, {
                source: 'mcp',
                clientName: msg.clientName || mcpClientMeta.name,
              });
              conn.sendJson({ type: 'tool_result', id: msg.id, ok: true, result });
            } catch (err) {
              conn.sendJson({
                type: 'tool_result',
                id: msg.id,
                ok: false,
                error: err.message || String(err),
              });
            }
          } else if (msg.type === 'ping') {
            conn.sendJson({ type: 'pong' });
          }
        }
      });

      conn.on('close', () => clearTimeout(authTimer));
    },
  });

  function handleExtensionMessage(conn, msg) {
    switch (msg.type) {
      case 'ping':
        conn.sendJson({ type: 'pong', ts: Date.now() });
        break;

      case 'tool_response':
      case 'inspect_target_response': {
        const pending = pendingExtensionCalls.get(msg.requestId);
        if (!pending) return;
        if (msg.ok) pending.resolve(msg.result);
        else pending.reject(new Error(msg.error || 'Extension call failed'));
        break;
      }

      case 'approval_response': {
        const pending = pendingApprovals.get(msg.approvalId);
        if (!pending) return;
        pending.resolve(Boolean(msg.approved), msg.rememberMode || null);
        break;
      }

      case 'clear_injection_alert': {
        injectionAlert = null;
        broadcastMcpStatus();
        break;
      }

      case 'set_permission_mode': {
        if (['ask_all', 'ask_risky', 'auto'].includes(msg.permissionMode)) {
          config = configOverride
            ? { ...config, permissionMode: msg.permissionMode }
            : saveBridgeConfig({ permissionMode: msg.permissionMode });
          broadcastMcpStatus();
        }
        break;
      }

      case 'config_update': {
        const allowed = [
          'backend',
          'geminiModel',
          'geminiApiKey',
          'permissionMode',
          'allowedUploadDirs',
          'restrictReadsToActiveOrPinned',
        ];
        const patch = {};
        for (const k of allowed) {
          if (msg.patch && msg.patch[k] !== undefined) patch[k] = msg.patch[k];
        }
        config = configOverride ? { ...config, ...patch } : saveBridgeConfig(patch);
        conn.sendJson({
          type: 'config_updated',
          config: sanitizePublicConfig(config),
          backends: detectBackends(config, { force: true }),
          resolvedBackend: resolveBackend(config).selected,
        });
        break;
      }

      case 'chat_send': {
        const sessionId = msg.sessionId || 'default';
        agentManager.runTurn({
          sessionId,
          prompt: String(msg.prompt || ''),
          contextTabs: msg.contextTabs || [],
          activeTab: msg.activeTab || null,
          emit: (event) => sendToExtension(event),
        });
        break;
      }

      case 'chat_cancel': {
        const sessionId = msg.sessionId || 'default';
        agentManager.cancelRun(sessionId);
        for (const [approvalId, pending] of pendingApprovals.entries()) {
          pending.resolve(false, null);
          pendingApprovals.delete(approvalId);
        }
        break;
      }

      case 'chat_reset': {
        screenTainted = false;
        injectionAlert = null;
        agentManager.resetSession(msg.sessionId || 'default');
        broadcastMcpStatus();
        conn.sendJson({ type: 'chat_reset_ok', sessionId: msg.sessionId || 'default' });
        break;
      }

      default:
        break;
    }
  }

  return {
    httpServer,
    token: resolvedExtensionToken,
    mcpToken: resolvedMcpToken,
    get port() {
      return actualPort();
    },
    start() {
      return new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(listenPort, host, () => {
          httpServer.off('error', reject);
          resolve({
            host,
            port: this.port,
            token: resolvedExtensionToken,
            mcpToken: resolvedMcpToken,
          });
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        if (extensionConn) extensionConn.close(1001, 'Hub shutting down');
        for (const c of mcpClients.keys()) c.close(1001, 'Hub shutting down');
        httpServer.close(() => resolve());
      });
    },
  };
}

function sanitizePublicConfig(cfg) {
  return {
    port: cfg.port,
    backend: cfg.backend,
    geminiModel: cfg.geminiModel,
    hasGeminiApiKey: Boolean(cfg.geminiApiKey || process.env.GEMINI_API_KEY),
    permissionMode: cfg.permissionMode,
    allowedUploadDirs: Array.isArray(cfg.allowedUploadDirs) ? cfg.allowedUploadDirs : [],
    restrictReadsToActiveOrPinned: cfg.restrictReadsToActiveOrPinned !== false,
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', (c) => {
      bytes += c.length;
      if (bytes > 10 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error(`Invalid JSON body: ${err.message}`));
      }
    });
    req.on('error', reject);
  });
}
