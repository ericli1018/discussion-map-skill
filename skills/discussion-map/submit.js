// Browser submit helper for discussion-map, adapted from agent-html-skills submit-handler.js
// (MIT License, © 2026 f-labs-io). Server mode only; no clipboard fallback.

(function () {
  function notify(text) {
    const el = document.createElement('div');
    el.setAttribute('role', 'status');
    el.textContent = text;
    Object.assign(el.style, {
      position: 'fixed', bottom: '16px', left: '50%',
      transform: 'translateX(-50%)', background: '#111', color: '#fff',
      padding: '10px 14px', borderRadius: '8px', font: '14px system-ui',
      zIndex: 99999, boxShadow: '0 4px 12px rgba(0,0,0,0.2)',
    });
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  async function submitToClaude(payload) {
    try {
      const r = await fetch(window.__CLAUDE_SUBMIT_URL__, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const m = window.__CLAUDE_SUBMIT_MESSAGES__ || {};
      if (!r.ok) {
        notify((m.failed || 'Submit failed: ') + r.status);
        return false;
      }
      notify(m.ok || 'Submitted to Claude.');
      return true;
    } catch (e) {
      const m = window.__CLAUDE_SUBMIT_MESSAGES__ || {};
      notify(m.unreachable || 'Submit failed: unreachable');
      return false;
    }
  }

  window.submitToClaude = submitToClaude;
})();
