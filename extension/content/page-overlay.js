(() => {
  if (window.__AGY_CHROME_OVERLAY_LOADED__) return;
  window.__AGY_CHROME_OVERLAY_LOADED__ = true;

  let hostEl = null;
  let shadow = null;
  let borderEl = null;
  let pillEl = null;
  let refsContainer = null;
  let cursorEl = null;
  let cursorTagEl = null;
  let cursorFadeTimer = null;
  let lastCursorPos = { x: Math.round(window.innerWidth * 0.5), y: Math.round(window.innerHeight * 0.5) };

  function ensureOverlay() {
    if (hostEl && document.documentElement.contains(hostEl)) return;
    hostEl = document.createElement('div');
    hostEl.id = 'agy-chrome-overlay-root';
    hostEl.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:2147483647;font-family:system-ui,-apple-system,sans-serif;';
    shadow = hostEl.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>
        .agy-border {
          position: fixed;
          inset: 0;
          pointer-events: none;
          box-shadow: inset 0 0 0 3px rgba(99, 102, 241, 0.85), inset 0 0 24px rgba(56, 189, 248, 0.35);
          opacity: 0;
          transition: opacity 0.2s ease;
        }
        .agy-border.active { opacity: 1; }
        .agy-pill {
          position: fixed;
          right: 16px;
          bottom: 16px;
          display: none;
          align-items: center;
          gap: 10px;
          padding: 7px 12px;
          border-radius: 999px;
          background: rgba(15, 23, 42, 0.92);
          color: #f8fafc;
          border: 1px solid rgba(99, 102, 241, 0.65);
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
          font-size: 12px;
          font-weight: 500;
          pointer-events: auto;
          backdrop-filter: blur(8px);
        }
        .agy-pill.active { display: inline-flex; }
        .agy-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: #38bdf8;
          box-shadow: 0 0 8px #38bdf8;
          animation: agy-blink 1.4s infinite ease-in-out;
        }
        @keyframes agy-blink {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.45; transform: scale(0.85); }
        }
        .agy-stop {
          background: #ef4444;
          color: #fff;
          border: none;
          border-radius: 999px;
          padding: 3px 9px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
        }
        .agy-stop:hover { background: #dc2626; }

        /* Animated multiplayer-style agent pointer */
        .agy-cursor {
          position: fixed;
          left: 0;
          top: 0;
          pointer-events: none;
          z-index: 20;
          opacity: 0;
          will-change: transform, opacity;
          transition:
            transform 0.38s cubic-bezier(0.22, 1, 0.36, 1),
            opacity 0.22s ease;
        }
        .agy-cursor.visible {
          opacity: 1;
        }
        .agy-cursor-inner {
          position: relative;
          display: inline-flex;
          align-items: flex-start;
          transition: transform 0.1s ease-out;
        }
        .agy-cursor.clicking .agy-cursor-inner {
          transform: scale(0.82);
        }
        .agy-cursor-svg {
          width: 24px;
          height: 24px;
          filter: drop-shadow(0 3px 6px rgba(15, 23, 42, 0.55));
          flex-shrink: 0;
        }
        .agy-cursor-tag {
          margin-left: 4px;
          margin-top: 14px;
          padding: 3px 9px;
          border-radius: 999px;
          background: linear-gradient(135deg, #4f46e5, #0284c7);
          color: #ffffff;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.1px;
          white-space: nowrap;
          max-width: 220px;
          overflow: hidden;
          text-overflow: ellipsis;
          box-shadow: 0 4px 12px rgba(15, 23, 42, 0.45);
          border: 1px solid rgba(255, 255, 255, 0.25);
        }

        .agy-pulse {
          position: fixed;
          width: 30px;
          height: 30px;
          margin-left: -15px;
          margin-top: -15px;
          border-radius: 50%;
          border: 2.5px solid #38bdf8;
          background: rgba(99, 102, 241, 0.24);
          pointer-events: none;
          z-index: 15;
          animation: agy-ripple 0.65s ease-out forwards;
        }
        @keyframes agy-ripple {
          0% { transform: scale(0.45); opacity: 1; }
          100% { transform: scale(2.0); opacity: 0; }
        }
        .agy-refs {
          position: fixed;
          inset: 0;
          pointer-events: none;
        }
        .agy-ref-tag {
          position: fixed;
          background: #4f46e5;
          color: #fff;
          font-size: 10px;
          font-weight: 700;
          padding: 1px 4px;
          border-radius: 3px;
          line-height: 1.2;
          box-shadow: 0 1px 4px rgba(0,0,0,0.4);
        }
      </style>
      <div class="agy-border"></div>
      <div class="agy-cursor">
        <div class="agy-cursor-inner">
          <svg class="agy-cursor-svg" viewBox="0 0 24 24" fill="none">
            <defs>
              <linearGradient id="agy-cur-g" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stop-color="#6366f1"/>
                <stop offset="100%" stop-color="#38bdf8"/>
              </linearGradient>
            </defs>
            <path d="M3 2 L20 11 L12 13.5 L9.5 21.5 Z" fill="url(#agy-cur-g)" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/>
          </svg>
          <span class="agy-cursor-tag">Antigravity</span>
        </div>
      </div>
      <div class="agy-pill">
        <span class="agy-dot"></span>
        <span>Antigravity active</span>
        <button class="agy-stop" type="button">Stop</button>
      </div>
      <div class="agy-refs"></div>
    `;
    document.documentElement.appendChild(hostEl);
    borderEl = shadow.querySelector('.agy-border');
    pillEl = shadow.querySelector('.agy-pill');
    refsContainer = shadow.querySelector('.agy-refs');
    cursorEl = shadow.querySelector('.agy-cursor');
    cursorTagEl = shadow.querySelector('.agy-cursor-tag');

    // Initialize cursor at center without transition flash
    cursorEl.style.transform = `translate3d(${lastCursorPos.x}px, ${lastCursorPos.y}px, 0)`;

    shadow.querySelector('.agy-stop').addEventListener('click', (e) => {
      if (!e.isTrusted) return;
      chrome.runtime.sendMessage({ type: 'AGY_EMERGENCY_STOP' }).catch(() => {});
      setActive(false);
    });
  }

  function hideCursor() {
    if (cursorFadeTimer) {
      clearTimeout(cursorFadeTimer);
      cursorFadeTimer = null;
    }
    if (cursorEl) {
      cursorEl.classList.remove('visible', 'clicking');
    }
  }

  function setActive(active) {
    ensureOverlay();
    borderEl.classList.toggle('active', Boolean(active));
    pillEl.classList.toggle('active', Boolean(active));
    if (!active) {
      hideCursor();
    }
  }

  function moveCursorAndAct(x, y, label, { ripple = true, clickPress = true } = {}) {
    ensureOverlay();
    const clampedX = Math.max(4, Math.min(Math.round(x), window.innerWidth - 8));
    const clampedY = Math.max(4, Math.min(Math.round(y), window.innerHeight - 8));

    cursorTagEl.textContent = label ? String(label).slice(0, 42) : 'Antigravity';
    cursorEl.classList.add('visible');

    // Force layout before updating transform on first appearance so glide animates smoothly
    void cursorEl.offsetWidth;
    lastCursorPos = { x: clampedX, y: clampedY };
    cursorEl.style.transform = `translate3d(${clampedX}px, ${clampedY}px, 0)`;

    if (clickPress) {
      setTimeout(() => {
        cursorEl.classList.add('clicking');
        setTimeout(() => cursorEl.classList.remove('clicking'), 140);
      }, 240);
    }

    if (ripple) {
      setTimeout(() => {
        const ring = document.createElement('div');
        ring.className = 'agy-pulse';
        ring.style.left = `${clampedX}px`;
        ring.style.top = `${clampedY}px`;
        shadow.appendChild(ring);
        setTimeout(() => ring.remove(), 700);
      }, 240);
    }

    if (cursorFadeTimer) clearTimeout(cursorFadeTimer);
    cursorFadeTimer = setTimeout(() => {
      if (cursorEl) cursorEl.classList.remove('visible');
    }, 6000);
  }

  function toggleRefLabels(show) {
    ensureOverlay();
    refsContainer.innerHTML = '';
    if (!show) return;
    document.querySelectorAll('[data-agy-ref]').forEach((el) => {
      const ref = el.getAttribute('data-agy-ref');
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      if (rect.bottom < 0 || rect.top > window.innerHeight) return;
      const tag = document.createElement('div');
      tag.className = 'agy-ref-tag';
      tag.textContent = ref;
      tag.style.left = `${Math.max(2, Math.round(rect.left))}px`;
      tag.style.top = `${Math.max(2, Math.round(rect.top))}px`;
      refsContainer.appendChild(tag);
    });
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'AGY_OVERLAY_STATE') {
      setActive(msg.active);
    } else if (msg.type === 'AGY_PULSE') {
      moveCursorAndAct(msg.x, msg.y, msg.label, {
        ripple: msg.ripple !== false,
        clickPress: msg.clickPress !== false,
      });
    } else if (msg.type === 'AGY_SHOW_REFS') {
      toggleRefLabels(msg.show);
    }
  });
})();
