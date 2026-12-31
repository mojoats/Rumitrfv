/* MNQ Journal AI Console — journal-page bridge (content script).
 *
 * Runs only on http://127.0.0.1:* / http://localhost:* pages.
 * It talks to the page's MAIN world through a same-page CustomEvent bus:
 *
 *   extension -> page : window.dispatchEvent(new CustomEvent(
 *                         'mnq-journal-ai:apply', { detail: { update, requestId } }))
 *   page -> extension : window CustomEvent 'mnq-journal-ai:result'
 *                         { detail: { requestId, ok, isNew, snapshotId, count, error } }
 *
 * The page-side half (patched into Ben_s_Ai_Trade_Journal.html) calls the
 * journal's own appendAIUpdate() exactly like the manual Paste AI update
 * button does — with the single confirm() auto-approved, because the user
 * already clicked "Analyze & apply" in the extension panel.
 *
 * Also answers 'getPacket' by clicking the journal's own Copy AI packet
 * path: it reads the packet from the fallback textarea the journal fills
 * (or, if the clipboard succeeded, reconstructs it the same way). To stay
 * dependency-free we simply invoke the journal's build via its button and
 * scrape #packetText; the patched journal also exposes
 * window.__mnqBuildPacket() which is preferred when present.
 */
(() => {
  if (window.__mnqJournalExtBridge) return; // idempotent
  window.__mnqJournalExtBridge = true;

  const APPLY = 'mnq-journal-ai:apply';
  const RESULT = 'mnq-journal-ai:result';
  const pending = new Map(); // requestId -> resolve

  window.addEventListener(RESULT, (e) => {
    const d = e.detail || {};
    const res = pending.get(d.requestId);
    if (res) {
      pending.delete(d.requestId);
      res(d);
    }
  });

  function applyViaPage(update, timeoutMs = 30000) {
    const requestId = 'r' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    return new Promise((resolve) => {
      pending.set(requestId, resolve);
      window.dispatchEvent(new CustomEvent(APPLY, { detail: { update, requestId } }));
      setTimeout(() => {
        if (pending.has(requestId)) {
          pending.delete(requestId);
          resolve({ ok: false, error: 'Journal page did not respond within 30s. Reload the journal tab and retry.' });
        }
      }, timeoutMs);
    });
  }

  async function getPacket() {
    // Preferred: patched journal exposes an explicit builder.
    if (typeof window.__mnqBuildPacket === 'function') {
      return { packet: await window.__mnqBuildPacket() };
    }
    // Fallback: drive the journal's own UI. copyAiPacket() writes to the
    // clipboard on success and fills #packetText on failure; either way we
    // then read #packetText (and, if empty, try the clipboard via the
    // hidden fallback the journal opens).
    const btn = document.getElementById('copyAiPacket');
    if (!btn) throw new Error('Journal page has no Copy AI packet button — is the patched journal loaded?');
    btn.click();
    await new Promise(r => setTimeout(r, 300));
    const ta = document.getElementById('packetText');
    let text = ta?.value || '';
    if (!text) {
      try { text = await navigator.clipboard.readText(); } catch { /* clipboard read needs focus */ }
    }
    if (!text) {
      // Last resort: open the fallback details the journal uses manually.
      const fb = document.getElementById('packetFallback');
      if (fb) fb.open = true;
      text = ta?.value || '';
    }
    if (!text) throw new Error('Could not read the AI packet from the journal page. Use the manual fallback (Copy packet manually) once, then retry.');
    return { packet: JSON.parse(text) };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    (async () => {
      try {
        if (msg.type === 'ping') {
          sendResponse({
            journal: !!document.getElementById('copyAiPacket'),
            title: document.title,
            url: location.href
          });
        } else if (msg.type === 'getPacket') {
          sendResponse({ ok: true, ...(await getPacket()) });
        } else if (msg.type === 'applyUpdate') {
          const r = await applyViaPage(msg.update);
          sendResponse({ ok: !!r.ok, isNew: r.isNew, snapshotId: r.snapshotId, count: r.count, error: r.error });
        } else {
          sendResponse({ ok: false, error: 'unknown message ' + msg.type });
        }
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  });

  // Tell the background a journal tab is ready so queued results drain.
  chrome.runtime.sendMessage({ type: 'journalReady' }).catch(() => {});

  // Small badge so the user can see the extension is attached to this page.
  const badge = document.createElement('div');
  badge.textContent = 'MNQ Journal AI Console attached';
  badge.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:2147483647;background:#122c2a;color:#e7bd85;'
    + 'font:12px system-ui;padding:6px 10px;border:1px solid #e7bd85;border-radius:999px;opacity:.92;pointer-events:none';
  (document.body || document.documentElement).appendChild(badge);
  setTimeout(() => badge.remove(), 4000);
})();
