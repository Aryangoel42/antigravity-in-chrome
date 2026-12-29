# Antigravity in Chrome

A **Claude-in-Chrome-style** agentic Chrome Side Panel extension **plus** a live **Antigravity MCP bridge** — zero third-party npm dependencies, built on Node.js ESM and Chrome Manifest V3.

## Demo

[![Antigravity in Chrome launch video](assets/demo-poster.jpg)](https://github.com/Aryangoel42/antigravity-in-chrome/raw/main/assets/demo.mp4)

> Click the preview above or open [`assets/demo.mp4`](assets/demo.mp4) directly to watch the 20s 1080p launch video.

## What You Get

1. **Chrome Side Panel Agent (inside your regular logged-in Chrome):**
   - Chat with your active tab or pin multiple tabs / entire Chrome Tab Groups into context.
   - Compact ref-based DOM & accessibility snapshots (`[e1]`, `[e2]`, … including hidden `<input type="file">` discovery), PNG screenshots (with optional `[eN]` ref overlays), real CDP clicks/typing/keyboard shortcuts, scroll, select, wait, console logs, network requests, JS evaluation, and **direct local-folder file uploads** (`local_list_folder` + `chrome_upload_file` via CDP `DOM.setFileInputFiles` with zero base64 size cap).
   - Pluggable agent backend:
     - **Antigravity CLI (`agy`)** — uses your local Antigravity Google OAuth login.
     - **Antigravity Python SDK (`google-antigravity`)** — optional Python worker.
     - **Gemini API (Built-in Agent Loop)** — multi-step function calling + screenshot vision directly in Node.js with `GEMINI_API_KEY`.
2. **Antigravity App / IDE / CLI MCP Bridge:**
   - Packaged as an Antigravity plugin (`antigravity-chrome`) exposing all 19 `chrome_*` / `local_*` tools over stdio MCP.
   - Auto-starts the local Hub (`127.0.0.1:47821`) when Antigravity invokes an MCP tool.
   - External Antigravity MCP actions stream live into the Chrome Side Panel and honor your Chrome permission mode!
3. **Safety & Controls:**
   - **3 Permission Modes:** `Ask Every`, `Ask Risky` (default), and `Autonomous`.
   - Dynamic risk escalation (clicks/inputs matching buy/pay/delete/submit/password require approval even in `Ask Risky`).
   - On-page Shadow-DOM indicator border, click highlight pulses, and one-click **Stop** button.
   - Loopback-only (`127.0.0.1`) Hub protected by a per-user random pairing token (`~/.antigravity-chrome/token`) and `Origin` allow-listing.
   - Prompt-injection boundary tags (`<untrusted_web_page_content>`) around page content and automatic redaction of `Authorization`/`Cookie` headers and password input values.

---

## Quick Start (3 Minutes)

### 1. Start the Local Bridge Hub
```powershell
cd "C:\Users\AUW\Desktop\antigravity access"
node bridge\src\cli.js hub
```
Copy the **Pairing token** printed in the terminal (or run `node bridge\src\cli.js token` any time).

### 2. Load the Chrome Extension
1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select:
   ```text
   C:\Users\AUW\Desktop\antigravity access\extension
   ```
4. Pin **Antigravity in Chrome** to your toolbar and click its icon to open the **Side Panel**.
5. Click the **Settings (⚙)** icon, paste your **Pairing token**, and click **Save & Connect Hub**.
6. *(For Side Panel chat)* Pick your backend in Settings:
   - If you have `agy` CLI installed & signed in, `Auto` picks it automatically.
   - Otherwise, paste a `GEMINI_API_KEY` and choose a model (e.g. `gemini-2.5-flash` or `gemini-2.5-pro`).

### 3. Connect Any AI Agent (Antigravity, Claude Desktop, Claude Code, Cursor, Gemini CLI, or Custom Agents)

You can connect **multiple agents at the same time** — the Hub tracks each agent by name in the Chrome Side Panel, routes approval prompts to Chrome, and serializes mutating clicks/types so concurrent agents don't collide.

**Option A — Automatic additive setup (creates `.bak` backups first):**
```powershell
# Preview changes first:
powershell -ExecutionPolicy Bypass -File "C:\Users\AUW\Desktop\antigravity access\scripts\setup-clients.ps1" -Client all -DryRun

# Install for a specific agent (antigravity | claude-desktop | claude-code | cursor | gemini-cli | all):
powershell -ExecutionPolicy Bypass -File "C:\Users\AUW\Desktop\antigravity access\scripts\setup-clients.ps1" -Client claude-desktop
powershell -ExecutionPolicy Bypass -File "C:\Users\AUW\Desktop\antigravity access\scripts\setup-clients.ps1" -Client antigravity
```

**Option B — Print exact copy-paste configs (including Streamable HTTP `/mcp` URL & Bearer token):**
```powershell
node bridge\src\cli.js config
```

**Option C — Streamable HTTP MCP (for LangGraph, OpenAI Agents, Claude Code HTTP, or scripts):**
- Endpoint: `POST http://127.0.0.1:47821/mcp`
- Headers: `Authorization: Bearer <token>`, `Content-Type: application/json`, optional `X-Agent-Client: My Agent`
- REST tool endpoint: `POST http://127.0.0.1:47821/api/tool` with `{ "name": "chrome_get_page_snapshot", "args": {} }`

---

## Project Layout

```text
├── bridge/
│   ├── src/
│   │   ├── cli.js              # CLI: hub | status | token
│   │   ├── hub.js              # Loopback HTTP + WebSocket Hub (127.0.0.1:47821)
│   │   ├── mcp-server.js       # Spec-compliant MCP stdio server (auto-starts Hub)
│   │   ├── agent-runner.js     # Pluggable Side Panel agent (agy / SDK / Gemini API)
│   │   ├── tools-schema.js     # 17 canonical browser tool schemas
│   │   ├── security.js         # Token auth, origin checks, risk classifier, untrusted wrapping
│   │   └── ws-server.js        # Zero-dependency RFC 6455 WebSocket server
│   └── python-sdk-worker.py    # Optional google-antigravity Python SDK worker
├── extension/
│   ├── manifest.json           # Chrome Manifest V3
│   ├── icons/                  # Generated PNG icons (16, 32, 48, 128)
│   ├── background/
│   │   ├── service-worker.js   # Hub WebSocket client, keepalive, approval & chat router
│   │   └── cdp-driver.js       # chrome.debugger (CDP 1.3) + DOM snapshot & input driver
│   ├── content/
│   │   └── page-overlay.js     # Shadow-DOM active glow border, click ripples, ref tags, Stop pill
│   └── sidepanel/
│       ├── index.html          # Side Panel UI
│       ├── styles.css
│       └── app.js
├── antigravity-plugin/         # Ready-to-install Antigravity Plugin bundle
└── scripts/
    ├── generate-icons.mjs      # Generates extension PNG icons & plugin SVG logo
    ├── install-plugin.ps1      # Installs plugin into ~/.gemini/config/plugins/antigravity-chrome
    └── test-e2e.mjs            # End-to-end automated verification suite
```

## Verification
```powershell
node scripts\test-e2e.mjs
```
