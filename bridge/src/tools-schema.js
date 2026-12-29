export const BROWSER_TOOLS = [
  {
    name: 'chrome_status',
    risk: 'read',
    description:
      'Check live bridge status: whether Google Chrome is connected, current permission mode, connected MCP agents, and configured Allowed Local Upload Folders.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_list_tabs',
    risk: 'read',
    description:
      'List open tabs in the user’s live Google Chrome browser, including tab IDs, titles, URLs, active status, window IDs, and tab group IDs.',
    inputSchema: {
      type: 'object',
      properties: {
        groupId: {
          type: 'integer',
          description: 'Optional Chrome tab group ID to filter tabs.',
        },
        onlyContextTabs: {
          type: 'boolean',
          description: 'If true, return only tabs currently pinned into the Side Panel context.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_list_tab_groups',
    risk: 'read',
    description: 'List all Chrome tab groups (ID, title, color, collapsed state) and their member tab IDs.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_create_tab',
    risk: 'medium',
    description: 'Open a new tab in Google Chrome and optionally navigate it to a URL.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL to open (http:// or https://).' },
        active: { type: 'boolean', description: 'Whether to focus the new tab (default true).' },
        groupId: { type: 'integer', description: 'Optional tab group ID to place the new tab in.' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_activate_tab',
    risk: 'low',
    description: 'Switch focus to a specific Chrome tab by tabId.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Chrome tab ID to activate.' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_close_tab',
    risk: 'high',
    description: 'Close a Chrome tab by tabId.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Chrome tab ID to close.' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_navigate',
    risk: 'medium',
    description: 'Navigate a tab to a URL, or perform back, forward, or reload.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        action: {
          type: 'string',
          enum: ['goto', 'back', 'forward', 'reload'],
          description: 'Navigation action (default "goto").',
        },
        url: { type: 'string', description: 'Destination URL when action is "goto".' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_get_page_snapshot',
    risk: 'read',
    description:
      'Capture a compact interactive DOM & accessibility snapshot of a tab: interactive elements indexed with refs like [e1], [e2] plus visible page text. Always call this before clicking or typing.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        maxTextChars: {
          type: 'integer',
          description: 'Maximum visible page text characters to include (default 8000, max 30000).',
        },
        includeHidden: {
          type: 'boolean',
          description: 'Include off-screen interactive elements (default false).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_take_screenshot',
    risk: 'read',
    description:
      'Capture a PNG screenshot of the visible area of a tab (returns an image block).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        showRefLabels: {
          type: 'boolean',
          description: 'Temporarily draw [eN] ref badges over interactive elements before capturing (default false).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_click',
    risk: 'medium',
    description:
      'Click an element in the page using its snapshot ref (e.g. "e12"), a CSS selector, or viewport (x, y) coordinates via Chrome DevTools Protocol.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        ref: { type: 'string', description: 'Element ref from chrome_get_page_snapshot (e.g. "e4").' },
        selector: { type: 'string', description: 'CSS selector fallback if ref is not provided.' },
        x: { type: 'number', description: 'Viewport X coordinate fallback.' },
        y: { type: 'number', description: 'Viewport Y coordinate fallback.' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default "left").' },
        clickCount: { type: 'integer', description: '1 for single click, 2 for double click (default 1).' },
        elementDescription: {
          type: 'string',
          description: 'Short human-readable label of what is being clicked (shown in permission prompt).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_type',
    risk: 'medium',
    description:
      'Focus an input/textarea/contenteditable element by ref or CSS selector and type text into it.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        ref: { type: 'string', description: 'Element ref from chrome_get_page_snapshot.' },
        selector: { type: 'string', description: 'CSS selector fallback.' },
        text: { type: 'string', description: 'Text to type.' },
        clear: { type: 'boolean', description: 'Select-all and clear existing text first (default true).' },
        submit: { type: 'boolean', description: 'Press Enter after typing (default false).' },
        elementDescription: {
          type: 'string',
          description: 'Human-readable field name (shown in permission prompt).',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_press_key',
    risk: 'medium',
    description:
      'Press a keyboard key or shortcut (e.g. "Enter", "Escape", "Tab", "ArrowDown", "Control+a", "Control+c").',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        key: { type: 'string', description: 'Key name or modifier combo like "Enter" or "Control+k".' },
      },
      required: ['key'],
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_select_option',
    risk: 'medium',
    description: 'Select an option in an HTML <select> element by value or visible label.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        ref: { type: 'string', description: 'Element ref from chrome_get_page_snapshot.' },
        selector: { type: 'string', description: 'CSS selector fallback.' },
        value: { type: 'string', description: 'Option value or visible text to select.' },
      },
      required: ['value'],
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_scroll',
    risk: 'low',
    description: 'Scroll the page viewport up/down/left/right or scroll a specific element ref into view.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        direction: { type: 'string', enum: ['down', 'up', 'left', 'right', 'top', 'bottom'] },
        amount: { type: 'integer', description: 'Pixels to scroll (default 600).' },
        ref: { type: 'string', description: 'Optional element ref to scroll into view.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_wait',
    risk: 'read',
    description: 'Wait until text appears, a CSS selector matches, or a short delay elapses.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        text: { type: 'string', description: 'Wait until this text is visible on the page.' },
        selector: { type: 'string', description: 'Wait until this CSS selector exists in the DOM.' },
        timeoutMs: { type: 'integer', description: 'Maximum wait in ms (default 5000, max 20000).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_get_console_logs',
    risk: 'read',
    description:
      'Retrieve captured console messages (log, warn, error) and uncaught JS exceptions from a tab via CDP.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        level: { type: 'string', enum: ['all', 'error', 'warn', 'log'], description: 'Filter by log level (default "all").' },
        limit: { type: 'integer', description: 'Max entries to return (default 50, max 200).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_get_network_requests',
    risk: 'read',
    description:
      'Retrieve recent HTTP/XHR/fetch network requests observed on a tab via CDP (sensitive auth/cookie headers redacted).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        filter: { type: 'string', description: 'Optional substring filter matched against request URL.' },
        onlyErrors: { type: 'boolean', description: 'If true, only return failed or >=400 status requests.' },
        limit: { type: 'integer', description: 'Max requests to return (default 40, max 150).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_evaluate_js',
    risk: 'high',
    description:
      'Evaluate a JavaScript expression in the page context via CDP Runtime.evaluate. High-risk: requires user approval unless in autonomous mode.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        expression: { type: 'string', description: 'JavaScript expression or IIFE to evaluate.' },
      },
      required: ['expression'],
      additionalProperties: false,
    },
  },
  {
    name: 'local_list_folder',
    risk: 'medium',
    description:
      'List files inside a local folder on the user’s computer (names, absolute paths, sizes) before uploading them to a website with chrome_upload_file.',
    inputSchema: {
      type: 'object',
      properties: {
        folderPath: {
          type: 'string',
          description: 'Absolute path to a local folder on the user’s device (e.g. "C:\\\\Users\\\\Name\\\\Desktop\\\\uploads").',
        },
        extensions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional file extension filter (e.g. [".pdf", ".png"]).',
        },
        pattern: {
          type: 'string',
          description: 'Optional filename substring or wildcard pattern (e.g. "invoice*" or "report").',
        },
        recursive: {
          type: 'boolean',
          description: 'Search nested subfolders up to depth 4 (default false).',
        },
        limit: {
          type: 'integer',
          description: 'Max files to return (default 100, max 200).',
        },
      },
      required: ['folderPath'],
      additionalProperties: false,
    },
  },
  {
    name: 'chrome_upload_file',
    risk: 'high',
    description:
      'Attach one or more local files (or all matching files from a local folder) directly from the user’s device to a webpage’s <input type="file"> via Chrome DevTools Protocol (DOM.setFileInputFiles). Bypasses model/extension upload size limits completely — works for large files and hidden file inputs.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: { type: 'integer', description: 'Target tab ID (defaults to active tab).' },
        ref: {
          type: 'string',
          description: 'Optional element ref for the <input type="file"> from chrome_get_page_snapshot.',
        },
        selector: {
          type: 'string',
          description: 'Optional CSS selector for the <input type="file"> (defaults to auto-detecting the page’s file input, including hidden inputs).',
        },
        inputIndex: {
          type: 'integer',
          description: 'Optional 0-based index when multiple <input type="file"> elements exist and neither ref nor selector is given.',
        },
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Explicit array of absolute local file paths to upload.',
        },
        folderPath: {
          type: 'string',
          description: 'Alternative to paths: upload matching files directly from this local folder.',
        },
        extensions: {
          type: 'array',
          items: { type: 'string' },
          description: 'When using folderPath, optional extension filter (e.g. [".pdf", ".jpg"]).',
        },
        pattern: {
          type: 'string',
          description: 'When using folderPath, optional filename substring or wildcard (e.g. "slide*").',
        },
        recursive: {
          type: 'boolean',
          description: 'When using folderPath, include subfolders (default false).',
        },
        maxFiles: {
          type: 'integer',
          description: 'When using folderPath, maximum number of files to attach (default 50, max 100).',
        },
      },
      additionalProperties: false,
    },
  },
];

export const TOOL_BY_NAME = new Map(BROWSER_TOOLS.map((t) => [t.name, t]));

export function toGeminiFunctionDeclarations() {
  return BROWSER_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  }));
}
