const CDP_VERSION = '1.3';
const MAX_CONSOLE_ENTRIES = 200;
const MAX_NETWORK_ENTRIES = 150;
const IDLE_DETACH_MS = 15_000;

const SENSITIVE_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-goog-api-key',
  'x-auth-token',
  'x-csrf-token',
  'x-xsrf-token',
  'x-access-token',
  'x-session-token',
  'x-amz-security-token',
  'api-key',
]);

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'api_key',
  'apikey',
  'key',
  'code',
  'secret',
  'password',
  'passwd',
  'session',
  'session_id',
  'sig',
  'signature',
  'auth',
]);

function redactUrlSecrets(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    let changed = false;
    for (const key of [...u.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        u.searchParams.set(key, '[REDACTED]');
        changed = true;
      }
    }
    return changed ? u.toString() : rawUrl;
  } catch {
    return rawUrl;
  }
}

const attachedTabs = new Set();
const idleDetachTimers = new Map();
const consoleBuffers = new Map();
const networkBuffers = new Map();
const networkByRequestId = new Map();

function clearIdleTimer(tabId) {
  const t = idleDetachTimers.get(tabId);
  if (t) {
    clearTimeout(t);
    idleDetachTimers.delete(tabId);
  }
}

async function detachTab(tabId) {
  clearIdleTimer(tabId);
  if (!attachedTabs.has(tabId)) return;
  attachedTabs.delete(tabId);
  notifyOverlay(tabId, { type: 'AGY_OVERLAY_STATE', active: false });
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // ignore already detached
  }
}

function scheduleIdleDetach(tabId) {
  clearIdleTimer(tabId);
  const timer = setTimeout(() => {
    idleDetachTimers.delete(tabId);
    detachTab(tabId);
  }, IDLE_DETACH_MS);
  idleDetachTimers.set(tabId, timer);
}

function ensureBuffers(tabId) {
  if (!consoleBuffers.has(tabId)) consoleBuffers.set(tabId, []);
  if (!networkBuffers.has(tabId)) networkBuffers.set(tabId, []);
}

function pushBounded(arr, item, max) {
  arr.push(item);
  if (arr.length > max) arr.splice(0, arr.length - max);
}

function redactHeaders(headers) {
  if (!headers || typeof headers !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = SENSITIVE_HEADERS.has(k.toLowerCase()) ? '[REDACTED]' : String(v);
  }
  return out;
}

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId != null) {
    clearIdleTimer(source.tabId);
    attachedTabs.delete(source.tabId);
    notifyOverlay(source.tabId, { type: 'AGY_OVERLAY_STATE', active: false });
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearIdleTimer(tabId);
  attachedTabs.delete(tabId);
  consoleBuffers.delete(tabId);
  networkBuffers.delete(tabId);
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId == null) return;
  ensureBuffers(tabId);

  if (method === 'Runtime.consoleAPICalled') {
    const text = (params.args || [])
      .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type))
      .join(' ');
    pushBounded(
      consoleBuffers.get(tabId),
      {
        ts: Date.now(),
        level: params.type || 'log',
        text: text.slice(0, 2000),
      },
      MAX_CONSOLE_ENTRIES,
    );
  } else if (method === 'Runtime.exceptionThrown') {
    const details = params.exceptionDetails || {};
    const msg = details.exception?.description || details.text || 'Uncaught exception';
    pushBounded(
      consoleBuffers.get(tabId),
      {
        ts: Date.now(),
        level: 'error',
        text: String(msg).slice(0, 2000),
        url: details.url || null,
        line: details.lineNumber ?? null,
      },
      MAX_CONSOLE_ENTRIES,
    );
  } else if (method === 'Network.requestWillBeSent') {
    const entry = {
      requestId: params.requestId,
      ts: Date.now(),
      method: params.request?.method || 'GET',
      url: redactUrlSecrets(params.request?.url || ''),
      resourceType: params.type || 'Other',
      requestHeaders: redactHeaders(params.request?.headers),
      status: null,
      statusText: null,
      failed: false,
      errorText: null,
    };
    networkByRequestId.set(params.requestId, entry);
    pushBounded(networkBuffers.get(tabId), entry, MAX_NETWORK_ENTRIES);
  } else if (method === 'Network.responseReceived') {
    const entry = networkByRequestId.get(params.requestId);
    if (entry) {
      entry.status = params.response?.status ?? null;
      entry.statusText = params.response?.statusText ?? null;
      entry.mimeType = params.response?.mimeType ?? null;
      entry.responseHeaders = redactHeaders(params.response?.headers);
    }
  } else if (method === 'Network.loadingFailed') {
    const entry = networkByRequestId.get(params.requestId);
    if (entry) {
      entry.failed = true;
      entry.errorText = params.errorText || 'Failed';
    }
  }
});

async function sendCdp(tabId, method, params = {}) {
  return await chrome.debugger.sendCommand({ tabId }, method, params);
}

export async function ensureAttached(tabId) {
  ensureBuffers(tabId);
  if (attachedTabs.has(tabId)) {
    notifyOverlay(tabId, { type: 'AGY_OVERLAY_STATE', active: true });
    scheduleIdleDetach(tabId);
    return;
  }
  await chrome.debugger.attach({ tabId }, CDP_VERSION);
  attachedTabs.add(tabId);
  await Promise.allSettled([
    sendCdp(tabId, 'DOM.enable'),
    sendCdp(tabId, 'Runtime.enable'),
    sendCdp(tabId, 'Network.enable'),
    sendCdp(tabId, 'Page.enable'),
  ]);
  notifyOverlay(tabId, { type: 'AGY_OVERLAY_STATE', active: true });
  scheduleIdleDetach(tabId);
}

export async function detachAllTabs() {
  const ids = [...attachedTabs];
  for (const tabId of ids) {
    await detachTab(tabId);
  }
}

function notifyOverlay(tabId, payload) {
  try {
    chrome.tabs.sendMessage(tabId, payload).catch(() => {});
  } catch {
    // ignore restricted pages
  }
}

export async function resolveTargetTab(tabId) {
  if (typeof tabId === 'number') {
    return await chrome.tabs.get(tabId);
  }
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!active) throw new Error('No active Chrome tab found.');
  return active;
}

function assertInspectableTab(tab) {
  const url = String(tab.url || '');
  // Strict allowlist: only http:// and https:// pages (blocks file://, view-source:, devtools://, chrome:// — SEC-11)
  if (!/^https?:\/\//i.test(url)) {
    throw new Error(
      `Cannot inspect or automate non-HTTP(S) page "${url}". Switch to a regular http:// or https:// tab.`,
    );
  }
}

function getTabOrigin(url) {
  try {
    return new URL(String(url || '')).origin;
  } catch {
    return '';
  }
}

async function evalInPage(tabId, fn, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: fn,
    args,
  });
  return results?.[0]?.result;
}

export async function inspectActionTarget(toolName, args = {}, { contextTabIds = [] } = {}) {
  const tab = await resolveTargetTab(args.tabId);
  const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const pinnedSet = new Set(contextTabIds || []);
  const isActiveOrPinned = Boolean((activeTab && activeTab.id === tab.id) || pinnedSet.has(tab.id));
  const origin = getTabOrigin(tab.url);

  const base = {
    tabId: tab.id,
    url: redactUrlSecrets(tab.url || ''),
    origin,
    title: tab.title || '',
    isActiveOrPinned,
  };

  if (
    !/^https?:\/\//i.test(tab.url || '') ||
    !['chrome_click', 'chrome_type', 'chrome_select_option'].includes(toolName)
  ) {
    return base;
  }

  if (!args.ref && !args.selector) {
    return base;
  }

  try {
    const observed = await evalInPage(
      tab.id,
      (targetRef, targetSelector) => {
        const el = targetRef
          ? document.querySelector(`[data-agy-ref="${CSS.escape(targetRef)}"]`)
          : targetSelector
            ? document.querySelector(targetSelector)
            : null;
        if (!el) return null;
        const tag = el.tagName.toLowerCase();
        const type = String(el.type || el.getAttribute('type') || '').toLowerCase();
        const name = el.getAttribute('name') || '';
        const ac = String(el.getAttribute('autocomplete') || '').toLowerCase();
        const aria = el.getAttribute('aria-label') || '';
        const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        const label = (aria || text || el.getAttribute('placeholder') || name || tag).slice(0, 120);
        const sensitiveRe = /(password|passwd|cc-number|cc-csc|cvv|cvc|otp|one-time-code|ssn|secret|token|api[-_]?key)/i;
        const isSensitiveInput =
          type === 'password' || sensitiveRe.test(`${ac} ${name} ${el.id || ''} ${aria}`);
        return {
          tag,
          type,
          name,
          label,
          href: tag === 'a' && el.href ? String(el.href).slice(0, 200) : '',
          isSensitiveInput,
        };
      },
      [args.ref || null, args.selector || null],
    );
    return observed ? { ...base, ...observed } : base;
  } catch {
    return base;
  }
}

export async function executeToolInChrome(toolName, args = {}, { contextTabIds = [] } = {}) {
  // Verify tab/origin binding from pre-approval inspection (prevents TOCTOU — SEC-05)
  if (args && (args._expectedTabId != null || args._expectedOrigin)) {
    const boundTabId = args._expectedTabId ?? args.tabId;
    const currentTab = await resolveTargetTab(boundTabId);
    const currentOrigin = getTabOrigin(currentTab.url);
    if (args._expectedOrigin && currentOrigin !== args._expectedOrigin) {
      throw new Error(
        `Aborted "${toolName}": tab origin changed from "${args._expectedOrigin}" to "${currentOrigin}" after approval.`,
      );
    }
    args = { ...args, tabId: currentTab.id };
  }
  switch (toolName) {
    case 'chrome_list_tabs':
      return await listTabs(args, contextTabIds);
    case 'chrome_list_tab_groups':
      return await listTabGroups();
    case 'chrome_create_tab':
      return await createTab(args);
    case 'chrome_activate_tab':
      return await activateTab(args);
    case 'chrome_close_tab':
      return await closeTab(args);
    case 'chrome_navigate':
      return await navigateTab(args);
    case 'chrome_get_page_snapshot':
      return await getPageSnapshot(args);
    case 'chrome_take_screenshot':
      return await takeScreenshot(args);
    case 'chrome_click':
      return await clickElement(args);
    case 'chrome_type':
      return await typeIntoElement(args);
    case 'chrome_press_key':
      return await pressKey(args);
    case 'chrome_select_option':
      return await selectOption(args);
    case 'chrome_scroll':
      return await scrollPage(args);
    case 'chrome_wait':
      return await waitInPage(args);
    case 'chrome_get_console_logs':
      return await getConsoleLogs(args);
    case 'chrome_get_network_requests':
      return await getNetworkRequests(args);
    case 'chrome_evaluate_js':
      return await evaluateJs(args);
    case 'chrome_upload_file':
      return await uploadFiles(args);
    default:
      throw new Error(`Unsupported tool: ${toolName}`);
  }
}

async function listTabs(args, contextTabIds) {
  const tabs = await chrome.tabs.query({});
  const contextSet = new Set(contextTabIds);
  let filtered = tabs.map((t) => ({
    id: t.id,
    windowId: t.windowId,
    groupId: t.groupId ?? -1,
    active: Boolean(t.active),
    pinned: Boolean(t.pinned),
    inContext: contextSet.has(t.id),
    title: t.title || '',
    url: t.url || '',
    status: t.status || '',
  }));
  if (typeof args.groupId === 'number') {
    filtered = filtered.filter((t) => t.groupId === args.groupId);
  }
  if (args.onlyContextTabs) {
    filtered = filtered.filter((t) => t.inContext);
  }
  return { tabs: filtered, count: filtered.length };
}

async function listTabGroups() {
  const groups = await chrome.tabGroups.query({});
  const tabs = await chrome.tabs.query({});
  const byGroup = new Map();
  for (const t of tabs) {
    if (t.groupId != null && t.groupId !== -1) {
      if (!byGroup.has(t.groupId)) byGroup.set(t.groupId, []);
      byGroup.get(t.groupId).push({ id: t.id, title: t.title || '', url: t.url || '' });
    }
  }
  return {
    groups: groups.map((g) => ({
      id: g.id,
      title: g.title || '(untitled group)',
      color: g.color,
      collapsed: g.collapsed,
      windowId: g.windowId,
      tabs: byGroup.get(g.id) || [],
    })),
  };
}

async function createTab(args) {
  const url = String(args.url || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('chrome_create_tab only allows http:// or https:// URLs.');
  }
  const tab = await chrome.tabs.create({ url, active: args.active !== false });
  if (typeof args.groupId === 'number' && args.groupId >= 0) {
    await chrome.tabs.group({ tabIds: tab.id, groupId: args.groupId });
  }
  await waitForTabComplete(tab.id, 8000);
  const fresh = await chrome.tabs.get(tab.id);
  return { tabId: fresh.id, url: fresh.url, title: fresh.title, message: `Opened ${fresh.url}` };
}

async function activateTab(args) {
  const tab = await chrome.tabs.update(args.tabId, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  return { tabId: tab.id, title: tab.title, url: tab.url, message: `Focused tab ${tab.id}` };
}

async function closeTab(args) {
  await chrome.tabs.remove(args.tabId);
  return { closedTabId: args.tabId, message: `Closed tab ${args.tabId}` };
}

async function navigateTab(args) {
  const tab = await resolveTargetTab(args.tabId);
  const action = args.action || 'goto';

  if (action === 'back') {
    await chrome.tabs.goBack(tab.id);
  } else if (action === 'forward') {
    await chrome.tabs.goForward(tab.id);
  } else if (action === 'reload') {
    await chrome.tabs.reload(tab.id);
  } else {
    const url = String(args.url || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      throw new Error('Navigation URL must start with http:// or https://');
    }
    await chrome.tabs.update(tab.id, { url });
  }
  await waitForTabComplete(tab.id, 10000);
  const updated = await chrome.tabs.get(tab.id);
  return { tabId: updated.id, url: updated.url, title: updated.title, message: `Navigated (${action})` };
}

async function getPageSnapshot(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  await ensureAttached(tab.id);

  const maxTextChars = Math.min(Math.max(Number(args.maxTextChars) || 8000, 500), 30000);
  const includeHidden = Boolean(args.includeHidden);

  const snapshot = await evalInPage(
    tab.id,
    (limitChars, allowOffscreen) => {
      document.querySelectorAll('[data-agy-ref]').forEach((el) => el.removeAttribute('data-agy-ref'));

      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const selector = [
        'a[href]',
        'button',
        'input:not([type="hidden"])',
        'textarea',
        'select',
        '[role="button"]',
        '[role="link"]',
        '[role="textbox"]',
        '[role="checkbox"]',
        '[role="radio"]',
        '[role="tab"]',
        '[role="menuitem"]',
        '[role="combobox"]',
        '[contenteditable="true"]',
      ].join(',');

      const seen = new Set();
      const elements = [];
      let refCounter = 1;

      const isVisible = (el) => {
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
          return false;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) return false;
        if (!allowOffscreen) {
          if (rect.bottom < -100 || rect.top > vh + 200 || rect.right < -50 || rect.left > vw + 50) {
            return false;
          }
        }
        return true;
      };

      for (const el of document.querySelectorAll(selector)) {
        if (seen.has(el) || el.closest('#agy-chrome-overlay-root')) continue;
        seen.add(el);
        if (!isVisible(el)) continue;
        if (elements.length >= 250) break;

        const ref = `e${refCounter++}`;
        el.setAttribute('data-agy-ref', ref);
        const rect = el.getBoundingClientRect();
        const tag = el.tagName.toLowerCase();
        const type = el.getAttribute('type') || undefined;
        const role = el.getAttribute('role') || tag;
        const ariaLabel = el.getAttribute('aria-label') || '';
        const placeholder = el.getAttribute('placeholder') || '';
        const rawText = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        const label = (ariaLabel || rawText || placeholder || el.getAttribute('title') || '').slice(0, 120);

        let value;
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
          const normalizedType = String(el.type || type || '').toLowerCase();
          const fieldSignals = `${el.getAttribute('autocomplete') || ''} ${el.getAttribute('name') || ''} ${el.id || ''} ${ariaLabel} ${placeholder}`;
          const isSensitive =
            normalizedType === 'password' ||
            /(password|passwd|cc-number|cc-csc|cvv|cvc|otp|one-time-code|ssn|secret|token|api[-_]?key)/i.test(
              fieldSignals,
            );
          value = isSensitive ? '[REDACTED]' : String(el.value || '').slice(0, 120);
        }

        const item = {
          ref,
          tag,
          role,
          label,
          rect: {
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2),
            w: Math.round(rect.width),
            h: Math.round(rect.height),
          },
        };
        if (type) item.type = type;
        if (value) item.value = value;
        if (el.disabled) item.disabled = true;
        if (typeof el.checked === 'boolean' && (type === 'checkbox' || type === 'radio')) {
          item.checked = el.checked;
        }
        if (tag === 'a' && el.href) item.href = el.href.slice(0, 200);
        elements.push(item);
      }

      const fileInputs = [];
      const collectFileInputs = (root) => {
        for (const el of root.querySelectorAll('input[type="file"]')) {
          if (el.closest && el.closest('#agy-chrome-overlay-root')) continue;
          let ref = el.getAttribute('data-agy-ref');
          if (!ref) {
            ref = `e${refCounter++}`;
            el.setAttribute('data-agy-ref', ref);
          }
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          const hidden =
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            Number(style.opacity) === 0 ||
            rect.width < 2 ||
            rect.height < 2;
          fileInputs.push({
            ref,
            id: el.id || undefined,
            name: el.name || undefined,
            accept: el.accept || undefined,
            multiple: Boolean(el.multiple),
            hidden,
          });
        }
        for (const host of root.querySelectorAll('*')) {
          if (host.shadowRoot) collectFileInputs(host.shadowRoot);
        }
      };
      collectFileInputs(document);

      const rawBodyText = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
      const text = rawBodyText.slice(0, limitChars);

      return {
        url: window.location.href,
        title: document.title,
        viewport: { width: vw, height: vh, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) },
        elementCount: elements.length,
        elements,
        fileInputs,
        text,
        textTruncated: rawBodyText.length > limitChars,
      };
    },
    [maxTextChars, includeHidden],
  );

  return { tabId: tab.id, ...snapshot };
}

async function takeScreenshot(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  await ensureAttached(tab.id);

  if (args.showRefLabels) {
    notifyOverlay(tab.id, { type: 'AGY_SHOW_REFS', show: true });
    await sleep(120);
  }

  let dataBase64;
  try {
    const shot = await sendCdp(tab.id, 'Page.captureScreenshot', { format: 'png' });
    dataBase64 = shot.data;
  } finally {
    if (args.showRefLabels) {
      notifyOverlay(tab.id, { type: 'AGY_SHOW_REFS', show: false });
    }
  }

  return {
    tabId: tab.id,
    url: tab.url,
    title: tab.title,
    width: tab.width || null,
    height: tab.height || null,
    mimeType: 'image/png',
    _imageBase64: dataBase64,
  };
}

async function locatePoint(tabId, { ref, selector, x, y }) {
  if (typeof x === 'number' && typeof y === 'number') {
    return { x, y, label: `(${Math.round(x)}, ${Math.round(y)})` };
  }
  const found = await evalInPage(
    tabId,
    (targetRef, targetSelector) => {
      const el = targetRef
        ? document.querySelector(`[data-agy-ref="${CSS.escape(targetRef)}"]`)
        : targetSelector
          ? document.querySelector(targetSelector)
          : null;
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const rect = el.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        label: (el.getAttribute('aria-label') || el.innerText || el.tagName).trim().slice(0, 80),
        tag: el.tagName.toLowerCase(),
      };
    },
    [ref || null, selector || null],
  );
  if (!found) {
    throw new Error(
      `Element not found (${ref ? `ref="${ref}"` : `selector="${selector}"`}). Call chrome_get_page_snapshot first to refresh refs.`,
    );
  }
  return found;
}

async function clickElement(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  await ensureAttached(tab.id);

  const pt = await locatePoint(tab.id, args);
  const button = args.button || 'left';
  const clickCount = Math.max(1, Math.min(Number(args.clickCount) || 1, 3));

  notifyOverlay(tab.id, {
    type: 'AGY_PULSE',
    x: pt.x,
    y: pt.y,
    label: args.elementDescription || pt.label || 'Clicking…',
    ripple: true,
    clickPress: true,
  });
  await sleep(260);

  await sendCdp(tab.id, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: pt.x,
    y: pt.y,
  });
  for (let i = 1; i <= clickCount; i++) {
    await sendCdp(tab.id, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: pt.x,
      y: pt.y,
      button,
      clickCount: i,
    });
    await sendCdp(tab.id, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: pt.x,
      y: pt.y,
      button,
      clickCount: i,
    });
  }

  return {
    tabId: tab.id,
    clicked: pt.label,
    x: Math.round(pt.x),
    y: Math.round(pt.y),
    message: `Clicked ${args.elementDescription || pt.label}`,
  };
}

async function typeIntoElement(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  await ensureAttached(tab.id);

  if (args.ref || args.selector) {
    const pt = await locatePoint(tab.id, args);
    notifyOverlay(tab.id, {
      type: 'AGY_PULSE',
      x: pt.x,
      y: pt.y,
      label: args.elementDescription ? `Typing: ${args.elementDescription}` : 'Typing…',
      ripple: true,
      clickPress: true,
    });
    await sleep(220);
    await sendCdp(tab.id, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: pt.x,
      y: pt.y,
      button: 'left',
      clickCount: 1,
    });
    await sendCdp(tab.id, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: pt.x,
      y: pt.y,
      button: 'left',
      clickCount: 1,
    });
  }

  if (args.clear !== false) {
    await dispatchKeyCombo(tab.id, 'Control+a');
    await dispatchKeyCombo(tab.id, 'Backspace');
  }

  const text = String(args.text ?? '');
  if (text.length > 0) {
    await sendCdp(tab.id, 'Input.insertText', { text });
  }

  if (args.submit) {
    await dispatchKeyCombo(tab.id, 'Enter');
  }

  return {
    tabId: tab.id,
    typedChars: text.length,
    submitted: Boolean(args.submit),
    message: `Typed ${text.length} chars${args.submit ? ' and pressed Enter' : ''}`,
  };
}

async function pressKey(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  await ensureAttached(tab.id);
  await dispatchKeyCombo(tab.id, String(args.key));
  return { tabId: tab.id, key: args.key, message: `Pressed ${args.key}` };
}

const SPECIAL_KEYS = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  Space: { key: ' ', code: 'Space', keyCode: 32 },
};

async function dispatchKeyCombo(tabId, combo) {
  const parts = combo.split('+').map((p) => p.trim());
  const mainKey = parts.pop();
  let modifiers = 0;
  for (const mod of parts) {
    const m = mod.toLowerCase();
    if (m === 'alt') modifiers |= 1;
    else if (m === 'control' || m === 'ctrl') modifiers |= 2;
    else if (m === 'meta' || m === 'cmd' || m === 'command') modifiers |= 4;
    else if (m === 'shift') modifiers |= 8;
  }

  const spec = SPECIAL_KEYS[mainKey] || {
    key: mainKey,
    code: mainKey.length === 1 ? `Key${mainKey.toUpperCase()}` : mainKey,
    keyCode: mainKey.length === 1 ? mainKey.toUpperCase().charCodeAt(0) : 0,
  };

  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    modifiers,
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.keyCode,
    nativeVirtualKeyCode: spec.keyCode,
  });

  if (spec.key === 'Enter') {
    await sendCdp(tabId, 'Input.dispatchKeyEvent', {
      type: 'char',
      modifiers,
      text: '\r',
      unmodifiedText: '\r',
    });
  } else if (spec.key.length === 1 && modifiers === 0) {
    await sendCdp(tabId, 'Input.dispatchKeyEvent', {
      type: 'char',
      text: spec.key,
      unmodifiedText: spec.key,
    });
  }

  await sendCdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers,
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.keyCode,
    nativeVirtualKeyCode: spec.keyCode,
  });
}

async function selectOption(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  const res = await evalInPage(
    tab.id,
    (targetRef, targetSelector, value) => {
      const el = targetRef
        ? document.querySelector(`[data-agy-ref="${CSS.escape(targetRef)}"]`)
        : document.querySelector(targetSelector);
      if (!el || el.tagName.toLowerCase() !== 'select') {
        return { ok: false, error: 'Target is not a <select> element.' };
      }
      const opt = [...el.options].find((o) => o.value === value || o.text.trim() === value);
      if (!opt) return { ok: false, error: `Option "${value}" not found.` };
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, selectedValue: opt.value, selectedText: opt.text.trim() };
    },
    [args.ref || null, args.selector || null, String(args.value)],
  );
  if (!res?.ok) throw new Error(res?.error || 'Failed to select option.');
  return { tabId: tab.id, ...res, message: `Selected "${res.selectedText}"` };
}

async function scrollPage(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  const amount = Number(args.amount) || 600;
  const direction = args.direction || 'down';
  const pos = await evalInPage(
    tab.id,
    (ref, dir, px) => {
      if (ref) {
        const el = document.querySelector(`[data-agy-ref="${CSS.escape(ref)}"]`);
        if (el) {
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
          return { scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) };
        }
      }
      const applyScroll = (target) => {
        if (target === window) {
          if (dir === 'top') window.scrollTo({ top: 0, behavior: 'instant' });
          else if (dir === 'bottom') window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' });
          else if (dir === 'up') window.scrollBy({ top: -px, behavior: 'instant' });
          else if (dir === 'left') window.scrollBy({ left: -px, behavior: 'instant' });
          else if (dir === 'right') window.scrollBy({ left: px, behavior: 'instant' });
          else window.scrollBy({ top: px, behavior: 'instant' });
          return { scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) };
        }
        if (dir === 'top') target.scrollTop = 0;
        else if (dir === 'bottom') target.scrollTop = target.scrollHeight;
        else if (dir === 'up') target.scrollTop -= px;
        else if (dir === 'left') target.scrollLeft -= px;
        else if (dir === 'right') target.scrollLeft += px;
        else target.scrollTop += px;
        return { scrollX: Math.round(target.scrollLeft), scrollY: Math.round(target.scrollTop) };
      };

      const beforeY = window.scrollY;
      const beforeX = window.scrollX;
      const winPos = applyScroll(window);
      if (winPos.scrollY !== Math.round(beforeY) || winPos.scrollX !== Math.round(beforeX)) {
        return winPos;
      }

      // Fallback for SPAs (LinkedIn, Gmail, Notion) with nested scroll containers
      let best = null;
      let bestScore = 0;
      for (const el of document.querySelectorAll('main, [role="main"], div, section')) {
        if (el.scrollHeight <= el.clientHeight + 40) continue;
        const st = window.getComputedStyle(el);
        if (st.overflowY !== 'auto' && st.overflowY !== 'scroll') continue;
        const score = el.clientWidth * el.clientHeight;
        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }
      return best ? applyScroll(best) : winPos;
    },
    [args.ref || null, direction, amount],
  );
  if (tab.width && tab.height) {
    notifyOverlay(tab.id, {
      type: 'AGY_PULSE',
      x: Math.round(tab.width * 0.5),
      y: Math.round(tab.height * 0.5),
      label: `Scrolling ${direction}`,
      ripple: false,
      clickPress: false,
    });
  }
  return { tabId: tab.id, direction, ...pos, message: `Scrolled ${direction}` };
}

async function waitInPage(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  const timeoutMs = Math.min(Math.max(Number(args.timeoutMs) || 5000, 100), 20000);

  if (!args.text && !args.selector) {
    await sleep(timeoutMs);
    return { tabId: tab.id, waitedMs: timeoutMs, matched: true, message: `Waited ${timeoutMs}ms` };
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const matched = await evalInPage(
      tab.id,
      (text, selector) => {
        if (selector && !document.querySelector(selector)) return false;
        if (text && !(document.body?.innerText || '').includes(text)) return false;
        return true;
      },
      [args.text || null, args.selector || null],
    );
    if (matched) {
      return { tabId: tab.id, matched: true, message: 'Condition matched' };
    }
    await sleep(250);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${args.selector || args.text}`);
}

async function getConsoleLogs(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  await ensureAttached(tab.id);
  const limit = Math.min(Math.max(Number(args.limit) || 50, 1), MAX_CONSOLE_ENTRIES);
  const level = args.level || 'all';
  let entries = consoleBuffers.get(tab.id) || [];
  if (level !== 'all') {
    entries = entries.filter((e) => e.level === level);
  }
  return {
    tabId: tab.id,
    url: tab.url,
    entries: entries.slice(-limit),
  };
}

async function getNetworkRequests(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  await ensureAttached(tab.id);
  const limit = Math.min(Math.max(Number(args.limit) || 40, 1), MAX_NETWORK_ENTRIES);
  let reqs = networkBuffers.get(tab.id) || [];
  if (args.filter) {
    const needle = String(args.filter).toLowerCase();
    reqs = reqs.filter((r) => r.url.toLowerCase().includes(needle));
  }
  if (args.onlyErrors) {
    reqs = reqs.filter((r) => r.failed || (typeof r.status === 'number' && r.status >= 400));
  }
  return {
    tabId: tab.id,
    url: tab.url,
    requests: reqs.slice(-limit),
  };
}

async function evaluateJs(args) {
  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  await ensureAttached(tab.id);
  const res = await sendCdp(tab.id, 'Runtime.evaluate', {
    expression: String(args.expression),
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(
      res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS evaluation failed',
    );
  }
  return {
    tabId: tab.id,
    url: tab.url,
    value: res.result?.value !== undefined ? res.result.value : res.result?.description ?? null,
  };
}

async function uploadFiles(args) {
  const files = Array.isArray(args.files) ? args.files : [];
  if (files.length === 0) {
    throw new Error('No local files provided to chrome_upload_file.');
  }

  const tab = await resolveTargetTab(args.tabId);
  assertInspectableTab(tab);
  await ensureAttached(tab.id);

  const ref = args.ref ? String(args.ref) : null;
  const selector = args.selector ? String(args.selector) : null;
  const inputIndex = Number.isInteger(args.inputIndex) ? args.inputIndex : 0;

  const findExpr = `(() => {
    const ref = ${JSON.stringify(ref)};
    const selector = ${JSON.stringify(selector)};
    const idx = ${JSON.stringify(inputIndex)};

    const collectAll = (root, out = []) => {
      for (const el of root.querySelectorAll('input[type="file"]')) {
        out.push(el);
      }
      for (const host of root.querySelectorAll('*')) {
        if (host.shadowRoot) collectAll(host.shadowRoot, out);
      }
      return out;
    };

    const pickFileInput = (el) => {
      if (!el) return null;
      if (el.tagName === 'INPUT' && el.type === 'file') return el;
      return el.querySelector ? el.querySelector('input[type="file"]') : null;
    };

    if (ref) {
      const byRef = document.querySelector('[data-agy-ref="' + CSS.escape(ref) + '"]');
      const matched = pickFileInput(byRef);
      if (matched) return matched;
    }
    if (selector) {
      const bySel = document.querySelector(selector);
      const matched = pickFileInput(bySel);
      if (matched) return matched;
    }
    const all = collectAll(document);
    if (all.length === 0) return null;
    return all[Math.max(0, Math.min(idx, all.length - 1))];
  })()`;

  const evalRes = await sendCdp(tab.id, 'Runtime.evaluate', {
    expression: findExpr,
    returnByValue: false,
  });

  const objectId = evalRes?.result?.objectId;
  if (!objectId) {
    throw new Error(
      'No <input type="file"> element found on this page. If the upload input only appears after clicking an "Upload" or "Attach" button, click that control first (or pass its ref/selector).',
    );
  }

  try {
    const metaRes = await sendCdp(tab.id, 'Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: `function() {
        const rect = this.getBoundingClientRect();
        return {
          multiple: Boolean(this.multiple),
          accept: this.accept || '',
          id: this.id || '',
          name: this.name || '',
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          hasRect: rect.width > 0 && rect.height > 0,
        };
      }`,
      returnByValue: true,
    });
    const inputMeta = metaRes?.result?.value || {};
    if (files.length > 1 && !inputMeta.multiple) {
      throw new Error(
        `This <input type="file"> only accepts 1 file at a time (multiple=false), but ${files.length} files were provided. Upload 1 file at a time.`,
      );
    }

    const described = await sendCdp(tab.id, 'DOM.describeNode', { objectId });
    const backendNodeId = described?.node?.backendNodeId;
    if (!backendNodeId) {
      throw new Error('Could not resolve CDP backendNodeId for the file input.');
    }

    if (inputMeta.hasRect) {
      notifyOverlay(tab.id, {
        type: 'AGY_PULSE',
        x: inputMeta.x,
        y: inputMeta.y,
        label: `Attaching ${files.length} file(s)`,
      });
    }

    await sendCdp(tab.id, 'DOM.setFileInputFiles', {
      backendNodeId,
      files,
    });

    const verifyRes = await sendCdp(tab.id, 'Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: `function() {
        const names = [...(this.files || [])].map((f) => ({ name: f.name, size: f.size, type: f.type }));
        return { attachedCount: names.length, attachedFiles: names };
      }`,
      returnByValue: true,
    });

    const verified = verifyRes?.result?.value || { attachedCount: files.length, attachedFiles: [] };
    const totalBytes = (args.fileDetails || []).reduce((s, f) => s + (f.sizeBytes || 0), 0);

    return {
      tabId: tab.id,
      url: tab.url,
      attachedCount: verified.attachedCount,
      attachedFiles: verified.attachedFiles,
      totalBytes,
      totalSize: args.fileDetails
        ? args.fileDetails.map((f) => `${f.name} (${f.sizeHuman})`).join(', ')
        : `${files.length} file(s)`,
      message: `Attached ${verified.attachedCount} local file(s) to <input type="file">`,
    };
  } finally {
    await sendCdp(tab.id, 'Runtime.releaseObject', { objectId }).catch(() => {});
  }
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      resolve();
    }, timeoutMs);

    const listener = (updatedId, info) => {
      if (updatedId === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
