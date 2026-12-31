/* MNQ Journal AI Console — service worker.
 *
 * Responsibilities (everything the Windows Sidebar + Python bridge used to do,
 * but inside Chrome/Opera MV3):
 *  - open/toggle the side panel from the toolbar action (Alt+J)
 *  - talk to the Colab Qwen tunnel: POST /jobs, poll GET /jobs/{id}
 *  - hold the in-flight job so closing the panel never loses a result
 *  - relay the finished JSON update to the Journal tab's content script,
 *    which applies it through the journal's own appendAIUpdate() (confirm
 *    prompt auto-approved, single click already given in this panel).
 *
 * Settings (tunnel URL + session key) live in chrome.storage.local only.
 * The key is never written to disk outside the browser profile, and is
 * only sent to the tunnel origin the user configured.
 */

const DEFAULTS = {
  tunnelUrl: '',
  sessionKey: '',
  instruction: 'Use AI BRIEF. Review the supplied chart using the journal rules. Return a JSON journal update.',
  pollMs: 3000,
  jobTimeoutMin: 20
};

const state = {
  job: null,          // { jobId, startedAt, snapshotId, source }
  result: null,       // last completed JSON update (object)
  lastError: '',
  pendingApply: null  // result waiting for a Journal tab to appear
};

async function getSettings() {
  const s = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...s };
}

function broadcast(type, payload = {}) {
  chrome.runtime.sendMessage({ type, ...payload }).catch(() => {});
}

async function setState(patch) {
  Object.assign(state, patch);
  broadcast('state', snapshot());
}

function snapshot() {
  return {
    job: state.job,
    hasResult: !!state.result,
    snapshotId: state.result?.market_snapshots?.[0]?.snapshot_id || '',
    lastError: state.lastError,
    pendingApply: !!state.pendingApply
  };
}

async function colabFetch(path, { method = 'GET', body } = {}) {
  const { tunnelUrl, sessionKey } = await getSettings();
  const base = String(tunnelUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('Set the Colab tunnel URL in Connection settings first.');
  if (!sessionKey) throw new Error('Set the Colab session key first.');
  const res = await fetch(base + path, {
    method,
    headers: {
      'X-Session-Key': sessionKey,
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    throw new Error(`Colab tunnel returned HTTP ${res.status}${data?.detail ? ': ' + data.detail : ''}`);
  }
  return data;
}

function validateUpdate(raw) {
  const update = raw?.update && typeof raw.update === 'object' ? raw.update : raw;
  if (!update || typeof update !== 'object' || Array.isArray(update)) {
    throw new Error('Model response is not a JSON object.');
  }
  const keys = ['predictions', 'ai_history', 'ai_changes', 'calendar_reviews',
    'preliminary_reviews', 'market_snapshots', 'paper_trades'];
  if (!keys.some(k => Array.isArray(update[k])) && !update.market_data) {
    throw new Error('Model response has no journal records (market_snapshots / predictions / …).');
  }
  const snap = Array.isArray(update.market_snapshots) ? update.market_snapshots[0] : null;
  if (snap) {
    if (snap.verdict && !['WAIT', 'VALID', 'INVALID', 'NO TRADE'].includes(snap.verdict)) snap.verdict = 'WAIT';
    if (snap.bias && !['Bullish', 'Bearish', 'Neutral', 'UNKNOWN'].includes(snap.bias)) snap.bias = 'UNKNOWN';
  }
  return update;
}

async function runJob(body) {
  const { pollMs, jobTimeoutMin } = await getSettings();
  const created = await colabFetch('/jobs', { method: 'POST', body });
  if (!created?.job_id) throw new Error('Colab server did not return a job_id.');
  state.job = { jobId: created.job_id, startedAt: Date.now(), status: 'running' };
  broadcast('state', snapshot());
  const deadline = Date.now() + jobTimeoutMin * 60 * 1000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, pollMs));
    const st = await colabFetch('/jobs/' + encodeURIComponent(created.job_id));
    if (st?.status === 'error') throw new Error(st.error || 'Colab analysis failed.');
    if (st?.status === 'done') {
      const update = validateUpdate(st.result);
      state.result = update;
      state.pendingApply = update;
      state.job = null;
      state.lastError = '';
      broadcast('state', snapshot());
      broadcast('result', { update });
      await tryApplyPending();
      return update;
    }
  }
  throw new Error('Analysis timed out. Check the Colab session and tunnel URL (rerunning the server cell creates a new URL + key).');
}

async function findJournalTab() {
  const tabs = await chrome.tabs.query({ url: ['http://127.0.0.1:*/*', 'http://localhost:*/*'] });
  // Prefer a tab that actually is the journal (has the AI handoff elements).
  for (const t of tabs) {
    try {
      const r = await chrome.tabs.sendMessage(t.id, { type: 'ping' });
      if (r?.journal) return t;
    } catch { /* content script not ready yet */ }
  }
  return tabs[0] || null;
}

async function tryApplyPending() {
  if (!state.pendingApply) return { applied: false, reason: 'nothing pending' };
  const tab = await findJournalTab();
  if (!tab) return { applied: false, reason: 'no-journal-tab' };
  try {
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'applyUpdate', update: state.pendingApply });
    if (r?.ok) {
      state.pendingApply = null;
      broadcast('state', snapshot());
      broadcast('applied', { snapshotId: r.snapshotId, isNew: r.isNew, count: r.count });
      return { applied: true, ...r };
    }
    return { applied: false, reason: r?.error || 'journal rejected the update' };
  } catch (e) {
    return { applied: false, reason: String(e?.message || e) };
  }
}

// Toolbar action toggles the side panel (Chrome/Opera MV3).
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(e => console.warn('[journal-ai] sidePanel behaviour:', e));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'getState') {
        sendResponse({ ...snapshot(), settings: await getSettings() });
      } else if (msg.type === 'saveSettings') {
        const patch = {};
        if (typeof msg.tunnelUrl === 'string') patch.tunnelUrl = msg.tunnelUrl.trim().replace(/\/+$/, '');
        if (typeof msg.sessionKey === 'string') patch.sessionKey = msg.sessionKey;
        if (typeof msg.instruction === 'string') patch.instruction = msg.instruction;
        await chrome.storage.local.set(patch);
        sendResponse({ ok: true, settings: await getSettings() });
      } else if (msg.type === 'startJob') {
        // Guard against a second launch while one is running.
        if (state.job) throw new Error('An analysis is already running (job ' + state.job.jobId + ').');
        sendResponse({ ok: true, started: true });
        runJob(msg.body).catch(async e => {
          state.job = null;
          state.lastError = String(e?.message || e);
          broadcast('state', snapshot());
          broadcast('error', { error: state.lastError });
          await setState({});
        });
      } else if (msg.type === 'applyPending') {
        sendResponse({ ok: true, ...(await tryApplyPending()) });
      } else if (msg.type === 'getResult') {
        sendResponse({ update: state.result });
      } else if (msg.type === 'clearResult') {
        state.result = null;
        state.pendingApply = null;
        broadcast('state', snapshot());
        sendResponse({ ok: true });
      } else if (msg.type === 'journalReady') {
        // A journal tab (re)loaded: drain anything queued while it was closed.
        tryApplyPending().catch(() => {});
        sendResponse({ ok: true });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String(e?.message || e) });
    }
  })();
  return true; // async sendResponse
});

// When a journal tab appears, apply a queued result immediately.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete' && state.pendingApply) tryApplyPending().catch(() => {});
});

console.log('[journal-ai] service worker ready');
