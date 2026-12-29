---
name: antigravity-chrome
description: >-
  Control and inspect the user's live, logged-in Google Chrome browser through
  the Antigravity in Chrome MV3 extension and local MCP bridge. Use when the
  user asks to read, debug, screenshot, or automate tabs in their regular Chrome
  browser (including pinned/grouped context tabs).
---

# Antigravity in Chrome Workflow

Use the `antigravity-chrome` MCP server tools to inspect and interact with the
user's live Google Chrome tabs without needing `--remote-debugging-port`.

## Recommended Sequence

1. **Discover tabs & pinned context:** Call `chrome_list_tabs` (or
   `chrome_list_tabs({ onlyContextTabs: true })` / `chrome_list_tab_groups`) to
   see what tabs the user has open or pinned in the Side Panel.
2. **Snapshot before acting:** Always call `chrome_get_page_snapshot` before
   clicking or typing. It returns compact interactive element refs (`e1`, `e2`,
   ...) and visible text.
3. **Describe actions clearly:** When calling `chrome_click` or `chrome_type`,
   always populate `elementDescription` (e.g., `"Search input"` or
   `"Save draft button"`). The user sees this label in the Side Panel approval
   card when permission gating is enabled.
4. **Uploading files from a local folder (no size cap):**
   - Call `local_list_folder` to inspect files in the user's folder (supports `extensions`, `pattern`, and `recursive`).
   - Call `chrome_upload_file` with `paths` or `folderPath` (+ optional `extensions`/`pattern`). It passes absolute local paths directly to Chrome via CDP `DOM.setFileInputFiles` (zero base64 transfer, no extension size cap, works on hidden `<input type="file">` elements found in `fileInputs` of `chrome_get_page_snapshot`).
   - Users can restrict uploads to specific directories in Side Panel Settings → **Allowed Local Upload Folders**.
5. **Visual & dev debugging:**
   - Use `chrome_take_screenshot` (optionally with `showRefLabels: true`) to
     inspect layout or confirm visual state.
   - Use `chrome_get_console_logs` and `chrome_get_network_requests` (with
     `onlyErrors: true` when triaging) to diagnose runtime/API bugs.
6. **Respect denials and stops:** If a tool returns `"User denied permission"`,
   do not retry it automatically — ask the user how they want to proceed.

## Troubleshooting Connection

If a tool reports that the Chrome extension is not connected:
1. Ensure the extension (`extension/`) is loaded unpacked in `chrome://extensions`.
2. Open the **Antigravity in Chrome** Side Panel and verify the Pairing Token
   from `npm run token` (or `~/.antigravity-chrome/token`) is saved.
