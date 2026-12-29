const port = chrome.runtime.connect({ name: 'sidepanel' });

const el = {
  statusDot: document.getElementById('status-dot'),
  statusLabel: document.getElementById('status-label'),
  mcpPill: document.getElementById('mcp-pill'),
  permSelect: document.getElementById('permission-select'),
  btnReset: document.getElementById('btn-reset'),
  btnSettings: document.getElementById('btn-settings'),
  btnSettingsClose: document.getElementById('btn-settings-close'),
  settingsDrawer: document.getElementById('settings-drawer'),
  btnTabs: document.getElementById('btn-tabs'),
  btnTabsRefresh: document.getElementById('btn-tabs-refresh'),
  tabPicker: document.getElementById('tab-picker'),
  tabPickerList: document.getElementById('tab-picker-list'),
  contextChips: document.getElementById('context-chips'),
  approvalBanner: document.getElementById('approval-banner'),
  messages: document.getElementById('messages'),
  emptyState: document.getElementById('empty-state'),
  promptInput: document.getElementById('prompt-input'),
  btnSend: document.getElementById('btn-send'),
  btnStop: document.getElementById('btn-stop'),
  inputPort: document.getElementById('input-port'),
  inputToken: document.getElementById('input-token'),
  btnConnect: document.getElementById('btn-connect'),
  selectBackend: document.getElementById('select-backend'),
  backendStatusRow: document.getElementById('backend-status-row'),
  inputModel: document.getElementById('input-model'),
  inputApiKey: document.getElementById('input-apikey'),
  inputUploadDirs: document.getElementById('input-upload-dirs'),
  btnSaveAgent: document.getElementById('btn-save-agent'),
  btnDetach: document.getElementById('btn-detach'),
  toast: document.getElementById('toast'),
};

let currentState = null;
let isRunning = false;
let currentAssistantBubble = null;
let currentAssistantText = '';
let currentToolCards = new Map();

function showToast(text) {
  el.toast.textContent = text;
  el.toast.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.toast.classList.add('hidden'), 2400);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMarkdownSafe(md) {
  const escaped = escapeHtml(md);
  const blocks = escaped.split(/```([\s\S]*?)```/g);
  let html = '';
  for (let i = 0; i < blocks.length; i++) {
    if (i % 2 === 1) {
      const cleaned = blocks[i].replace(/^[a-z0-9_-]+\n/i, '');
      html += `<pre><code>${cleaned}</code></pre>`;
    } else {
      let part = blocks[i];
      part = part.replace(/`([^`\n]+)`/g, '<code>$1</code>');
      part = part.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
      part = part.replace(/_([^_\n]+)_/g, '<em>$1</em>');
      part = part.replace(/\n/g, '<br>');
      html += part;
    }
  }
  return html;
}

function scrollToBottom() {
  el.messages.scrollTop = el.messages.scrollHeight;
}

function setRunning(running) {
  isRunning = running;
  el.btnSend.classList.toggle('hidden', running);
  el.btnStop.classList.toggle('hidden', !running);
}

function appendUserMessage(text) {
  el.emptyState.classList.add('hidden');
  const div = document.createElement('div');
  div.className = 'msg user';
  div.textContent = text;
  el.messages.appendChild(div);
  scrollToBottom();
}

function startAssistantBubble() {
  el.emptyState.classList.add('hidden');
  const div = document.createElement('div');
  div.className = 'msg assistant';
  const toolsHost = document.createElement('div');
  toolsHost.className = 'tools-host';
  const textHost = document.createElement('div');
  textHost.className = 'text-host';
  div.appendChild(toolsHost);
  div.appendChild(textHost);
  el.messages.appendChild(div);
  currentAssistantBubble = { div, toolsHost, textHost };
  currentAssistantText = '';
  currentToolCards = new Map();
  scrollToBottom();
}

function appendError(text) {
  el.emptyState.classList.add('hidden');
  const div = document.createElement('div');
  div.className = 'msg error';
  div.textContent = text;
  el.messages.appendChild(div);
  scrollToBottom();
}

function appendExternalActivity(msg) {
  el.emptyState.classList.add('hidden');
  const id = `mcp-${msg.requestId}`;
  let node = document.getElementById(id);
  if (!node) {
    node = document.createElement('div');
    node.id = id;
    node.className = 'msg mcp-activity';
    el.messages.appendChild(node);
  }
  const icon = msg.phase === 'start' ? '⏳' : msg.phase === 'done' ? '✓' : '✕';
  const caller = msg.clientName || 'External Agent';
  node.textContent = `${icon} ${caller} → ${msg.toolName}${msg.error ? ` (${msg.error})` : ''}`;
  scrollToBottom();
}

function renderState(state) {
  currentState = state;
  el.statusDot.classList.toggle('online', Boolean(state.connected));
  if (state.connected) {
    const backendLabel = state.resolvedBackend && state.resolvedBackend !== 'none'
      ? `Connected · ${state.resolvedBackend}`
      : 'Connected · MCP ready';
    el.statusLabel.textContent = backendLabel;
  } else {
    el.statusLabel.textContent = state.hubToken ? 'Reconnecting…' : 'Setup needed';
  }

  if (state.mcpClientCount > 0) {
    const names = (state.mcpClients || []).map((c) => c.name).filter(Boolean);
    const uniqueNames = [...new Set(names)];
    el.mcpPill.textContent =
      uniqueNames.length === 1 && state.mcpClientCount === 1
        ? uniqueNames[0].slice(0, 16)
        : `Agents · ${state.mcpClientCount}`;
    el.mcpPill.title = uniqueNames.length
      ? `Connected MCP agents: ${uniqueNames.join(', ')}`
      : `${state.mcpClientCount} MCP agent(s) connected`;
    el.mcpPill.classList.remove('hidden');
  } else {
    el.mcpPill.classList.add('hidden');
  }

  if (state.permissionMode) {
    el.permSelect.value = state.permissionMode;
  }

  if (document.activeElement !== el.inputPort) {
    el.inputPort.value = state.hubPort || 47821;
  }
  if (document.activeElement !== el.inputToken && state.hubToken && !el.inputToken.value) {
    el.inputToken.value = state.hubToken;
  }
  if (state.config) {
    if (document.activeElement !== el.selectBackend) {
      el.selectBackend.value = state.config.backend || 'auto';
    }
    if (document.activeElement !== el.inputModel && state.config.geminiModel) {
      el.inputModel.value = state.config.geminiModel;
    }
    if (document.activeElement !== el.inputUploadDirs && Array.isArray(state.config.allowedUploadDirs)) {
      el.inputUploadDirs.value = state.config.allowedUploadDirs.join('\n');
    }
    el.inputApiKey.placeholder = state.config.hasGeminiApiKey
      ? 'Configured (leave blank to keep current key)'
      : 'Optional if using agy CLI or env var';
  }

  if (state.backends) {
    const b = state.backends;
    el.backendStatusRow.innerHTML = [
      `<span class="status-badge ${b.agy?.available ? 'ready' : ''}">agy CLI: ${b.agy?.available ? 'Ready' : 'Not found'}</span>`,
      `<span class="status-badge ${b.sdk?.available ? 'ready' : ''}">Python SDK: ${b.sdk?.available ? 'Ready' : 'Not installed'}</span>`,
      `<span class="status-badge ${b.gemini?.available ? 'ready' : ''}">Gemini API: ${b.gemini?.available ? 'Ready' : 'No key'}</span>`,
    ].join('');
  }

  renderApprovals(state.pendingApprovals || []);
  refreshContextChips();
}

function renderApprovals(approvals) {
  if (!approvals.length) {
    el.approvalBanner.classList.add('hidden');
    el.approvalBanner.innerHTML = '';
    return;
  }
  const req = approvals[0];
  const riskLevel = req.risk?.level || 'high';
  const callerLabel = req.clientName || (req.source === 'sidepanel' ? 'Side Panel' : 'External Agent');
  const verified = req.verifiedTarget;
  const verifiedHtml = verified
    ? `<div style="font-size:11px;color:#93c5fd;background:rgba(15,23,42,0.75);padding:5px 8px;border-radius:6px;border:1px solid #334169;">
        <strong>Verified target:</strong> ${escapeHtml(verified.origin || verified.url || 'unknown')}${verified.label ? ` · &lt;${escapeHtml(verified.tag || 'el')}&gt; "${escapeHtml(verified.label)}"` : ''}
       </div>`
    : '';
  const injectionHtml = req.injectionAlert?.detected
    ? `<div style="font-size:11px;color:#fecaca;background:rgba(239,68,68,0.2);padding:5px 8px;border-radius:6px;border:1px solid #ef4444;">
        <strong>Screen Injection Guard:</strong> Suspicious prompt-like text was seen on screen (${escapeHtml((req.injectionAlert.matches || []).join(', '))}). Verify this action carefully!
       </div>`
    : '';
  el.approvalBanner.classList.remove('hidden');
  el.approvalBanner.innerHTML = `
    <div class="approval-header">
      <span>Approve ${escapeHtml(callerLabel)} Action: ${escapeHtml(req.toolName)}</span>
      <span class="risk-tag ${riskLevel === 'medium' ? 'medium' : ''}">${escapeHtml(riskLevel)}</span>
    </div>
    ${injectionHtml}
    ${verifiedHtml}
    <div style="font-size:11.5px;color:#e2e8f0;">${escapeHtml(req.risk?.reason || '')}</div>
    <div class="approval-code">${escapeHtml(JSON.stringify(req.args || {}, null, 2))}</div>
    <div class="approval-actions">
      <button class="approve-btn" data-act="allow">Allow once</button>
      <button class="deny-btn" data-act="deny">Deny</button>
      <button class="auto-btn" data-act="auto" title="Switch to Autonomous mode (high-risk actions after reading web pages still require approval)">Switch to Autonomous</button>
    </div>
  `;

  el.approvalBanner.querySelector('[data-act="allow"]').addEventListener('click', () => {
    port.postMessage({ type: 'approval_decision', approvalId: req.approvalId, approved: true });
  });
  el.approvalBanner.querySelector('[data-act="deny"]').addEventListener('click', () => {
    port.postMessage({ type: 'approval_decision', approvalId: req.approvalId, approved: false });
  });
  el.approvalBanner.querySelector('[data-act="auto"]').addEventListener('click', () => {
    port.postMessage({
      type: 'approval_decision',
      approvalId: req.approvalId,
      approved: true,
      rememberMode: 'auto',
    });
  });
}

async function refreshContextChips() {
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const pinnedIds = currentState?.contextTabIds || [];
  const allTabs = await chrome.tabs.query({});
  const byId = new Map(allTabs.map((t) => [t.id, t]));

  el.contextChips.innerHTML = '';

  const activeChip = document.createElement('span');
  activeChip.className = 'chip chip-active';
  activeChip.textContent = active ? `Active: ${active.title || active.url}` : 'No active tab';
  activeChip.title = active?.url || '';
  el.contextChips.appendChild(activeChip);

  for (const id of pinnedIds) {
    const tab = byId.get(id);
    if (!tab) continue;
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.title = tab.url || '';
    chip.innerHTML = `<span>${escapeHtml((tab.title || tab.url || '').slice(0, 26))}</span><span class="chip-remove">×</span>`;
    chip.querySelector('.chip-remove').addEventListener('click', () => {
      const next = pinnedIds.filter((x) => x !== id);
      port.postMessage({ type: 'set_context_tabs', tabIds: next });
    });
    el.contextChips.appendChild(chip);
  }
}

async function renderTabPicker() {
  const tabs = await chrome.tabs.query({});
  const groups = await chrome.tabGroups.query({});
  const pinned = new Set(currentState?.contextTabIds || []);
  el.tabPickerList.innerHTML = '';

  for (const g of groups) {
    const memberTabs = tabs.filter((t) => t.groupId === g.id);
    if (!memberTabs.length) continue;
    const row = document.createElement('div');
    row.className = 'tab-group-row';
    row.innerHTML = `<span>Group: ${escapeHtml(g.title || 'Untitled')} (${memberTabs.length})</span>`;
    const btn = document.createElement('button');
    btn.className = 'mini-btn';
    btn.textContent = 'Pin group';
    btn.addEventListener('click', () => {
      const next = new Set(pinned);
      memberTabs.forEach((t) => next.add(t.id));
      port.postMessage({ type: 'set_context_tabs', tabIds: [...next] });
      renderTabPicker();
    });
    row.appendChild(btn);
    el.tabPickerList.appendChild(row);
  }

  for (const t of tabs) {
    const item = document.createElement('label');
    item.className = 'tab-item';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = pinned.has(t.id);
    cb.addEventListener('change', () => {
      const next = new Set(currentState?.contextTabIds || []);
      if (cb.checked) next.add(t.id);
      else next.delete(t.id);
      port.postMessage({ type: 'set_context_tabs', tabIds: [...next] });
    });
    const span = document.createElement('span');
    span.className = 'tab-item-title';
    span.textContent = t.title || t.url || `Tab ${t.id}`;
    span.title = t.url || '';
    item.appendChild(cb);
    item.appendChild(span);
    el.tabPickerList.appendChild(item);
  }
}

function sendPrompt(text) {
  const trimmed = text.trim();
  if (!trimmed || isRunning) return;
  appendUserMessage(trimmed);
  startAssistantBubble();
  setRunning(true);
  el.promptInput.value = '';
  el.promptInput.style.height = 'auto';
  port.postMessage({ type: 'chat_send', sessionId: 'default', prompt: trimmed });
}

port.onMessage.addListener((msg) => {
  switch (msg.type) {
    case 'state':
      renderState(msg.state);
      break;
    case 'toast':
      showToast(msg.message);
      break;
    case 'external_tool_activity':
      appendExternalActivity(msg);
      break;
    case 'chat_start':
      if (!currentAssistantBubble) startAssistantBubble();
      setRunning(true);
      break;
    case 'chat_thought': {
      if (!currentAssistantBubble) startAssistantBubble();
      let tb = currentAssistantBubble.toolsHost.querySelector('.thought-box');
      if (!tb) {
        tb = document.createElement('div');
        tb.className = 'thought-box';
        currentAssistantBubble.toolsHost.appendChild(tb);
      }
      tb.textContent += msg.text;
      scrollToBottom();
      break;
    }
    case 'chat_tool_call': {
      if (!currentAssistantBubble) startAssistantBubble();
      const card = document.createElement('details');
      card.className = 'tool-card';
      card.innerHTML = `
        <summary><span class="tc-icon">⏳</span><strong>${escapeHtml(msg.toolName)}</strong><span class="tc-sum" style="color:#94a3b8;margin-left:auto;">running…</span></summary>
        <div class="tool-meta">${escapeHtml(JSON.stringify(msg.args || {}, null, 2))}</div>
      `;
      currentAssistantBubble.toolsHost.appendChild(card);
      if (msg.callId) currentToolCards.set(msg.callId, card);
      scrollToBottom();
      break;
    }
    case 'chat_tool_result': {
      const card = msg.callId ? currentToolCards.get(msg.callId) : null;
      if (card) {
        card.querySelector('.tc-icon').textContent = msg.ok ? '✓' : '✕';
        card.querySelector('.tc-sum').textContent = msg.summary || (msg.ok ? 'done' : 'failed');
      }
      scrollToBottom();
      break;
    }
    case 'chat_delta':
      if (!currentAssistantBubble) startAssistantBubble();
      currentAssistantText += msg.text || '';
      currentAssistantBubble.textHost.innerHTML = renderMarkdownSafe(currentAssistantText);
      scrollToBottom();
      break;
    case 'chat_done':
      setRunning(false);
      currentAssistantBubble = null;
      break;
    case 'chat_cancelled':
      setRunning(false);
      if (currentAssistantBubble && !currentAssistantText) {
        currentAssistantBubble.textHost.textContent = 'Stopped by user.';
      }
      currentAssistantBubble = null;
      showToast('Stopped');
      break;
    case 'chat_error':
      setRunning(false);
      currentAssistantBubble = null;
      appendError(msg.error || 'Unknown error');
      break;
    case 'chat_reset_ok':
      el.messages.innerHTML = '';
      el.messages.appendChild(el.emptyState);
      el.emptyState.classList.remove('hidden');
      currentAssistantBubble = null;
      setRunning(false);
      showToast('Conversation cleared');
      break;
    default:
      break;
  }
});

el.btnSend.addEventListener('click', () => sendPrompt(el.promptInput.value));
el.btnStop.addEventListener('click', () => port.postMessage({ type: 'chat_cancel', sessionId: 'default' }));
el.btnReset.addEventListener('click', () => port.postMessage({ type: 'chat_reset', sessionId: 'default' }));

el.promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendPrompt(el.promptInput.value);
  }
});

el.promptInput.addEventListener('input', () => {
  el.promptInput.style.height = 'auto';
  el.promptInput.style.height = `${Math.min(el.promptInput.scrollHeight, 120)}px`;
});

el.permSelect.addEventListener('change', () => {
  port.postMessage({ type: 'set_permission_mode', permissionMode: el.permSelect.value });
});

el.btnSettings.addEventListener('click', () => {
  el.tabPicker.classList.add('hidden');
  el.settingsDrawer.classList.toggle('hidden');
});
el.btnSettingsClose.addEventListener('click', () => el.settingsDrawer.classList.add('hidden'));

el.btnTabs.addEventListener('click', () => {
  el.settingsDrawer.classList.add('hidden');
  const opening = el.tabPicker.classList.contains('hidden');
  el.tabPicker.classList.toggle('hidden');
  if (opening) renderTabPicker();
});
el.btnTabsRefresh.addEventListener('click', renderTabPicker);

el.btnConnect.addEventListener('click', () => {
  port.postMessage({
    type: 'save_connection',
    hubPort: Number(el.inputPort.value) || 47821,
    hubToken: el.inputToken.value.trim(),
  });
  showToast('Connecting to local Hub…');
});

el.btnSaveAgent.addEventListener('click', () => {
  const allowedUploadDirs = el.inputUploadDirs.value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const patch = {
    backend: el.selectBackend.value,
    geminiModel: el.inputModel.value.trim() || 'gemini-2.5-flash',
    allowedUploadDirs,
  };
  if (el.inputApiKey.value.trim()) {
    patch.geminiApiKey = el.inputApiKey.value.trim();
    el.inputApiKey.value = '';
  }
  port.postMessage({ type: 'config_update', patch });
});

el.btnDetach.addEventListener('click', () => port.postMessage({ type: 'detach_all' }));

document.querySelectorAll('.starter-btn').forEach((btn) => {
  btn.addEventListener('click', () => sendPrompt(btn.dataset.prompt || ''));
});

chrome.tabs.onActivated.addListener(() => refreshContextChips());
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (info.status === 'complete' || info.title) refreshContextChips();
});

port.postMessage({ type: 'get_state' });
