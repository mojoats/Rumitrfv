/* MNQ Journal AI Console — side panel controller.
 * Capture (visibleTab) -> packet (journal tab) -> Colab /jobs -> apply.
 * All long-running work lives in the background worker; this panel is a
 * thin view over getState / result / applied / error messages.
 */
const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);

let imageDataUrl = '';   // data:image/png;base64,… (kept in memory only)
let imageName = '';
let packet = null;
let applying = false;

function setStatus(text, kind = '') {
  const el = $('status');
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

async function refreshJournalState() {
  const tabs = await chrome.tabs.query({ url: ['http://127.0.0.1:*/*', 'http://localhost:*/*'] });
  let found = null;
  for (const t of tabs) {
    try {
      const r = await chrome.tabs.sendMessage(t.id, { type: 'ping' });
      if (r?.journal) { found = { tab: t, info: r }; break; }
    } catch { /* not ready */ }
  }
  $('journalState').textContent = found
    ? 'found — ' + found.info.title
    : (tabs.length ? 'tab present but journal not detected (reload it)' : 'no journal tab open (expected http://127.0.0.1:8771/)');
  return found;
}

async function refreshChartState() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  $('chartState').textContent = tab
    ? (tab.title || tab.url || '—')
    : 'no active tab';
  return tab;
}

function showPreview(dataUrl) {
  $('preview').src = dataUrl;
  $('previewWrap').hidden = false;
}

$('captureChart').onclick = async () => {
  try {
    const tab = await refreshChartState();
    if (!tab) throw new Error('No active tab to capture.');
    // Make sure the panel's own window is not the active tab.
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    imageDataUrl = dataUrl;
    imageName = 'chart-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png';
    showPreview(dataUrl);
    $('imageInfo').textContent = 'Captured: ' + (tab.title || tab.url || 'active tab') + ' · ' + imageName;
    setStatus('Chart screenshot captured. Downscale note: the Colab server reads the Drive copy in the old flow; here the image is sent directly as data to the tunnel (see notebook extension note).');
  } catch (e) {
    setStatus('Capture failed: ' + (e?.message || e) + ' — try “Use image file…” instead.', 'bad');
  }
};

$('pickImage').onclick = () => $('imageFile').click();
$('imageFile').onchange = async (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  const buf = await f.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buf);
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  imageDataUrl = 'data:' + f.type + ';base64,' + btoa(binary);
  imageName = f.name;
  showPreview(imageDataUrl);
  $('imageInfo').textContent = 'Using file: ' + f.name + ' (' + Math.round(f.size / 1024) + ' KB)';
  e.target.value = '';
};

$('loadPacket').onclick = async () => {
  try {
    const found = await refreshJournalState();
    if (!found) throw new Error('No journal tab found. Open the journal (http://127.0.0.1:8771/) and reload it once so the extension attaches.');
    const r = await chrome.tabs.sendMessage(found.tab.id, { type: 'getPacket' });
    if (!r?.ok) throw new Error(r?.error || 'Journal did not return a packet.');
    packet = r.packet;
    $('packetInfo').textContent = 'Packet loaded · selectedDate ' + (packet.selectedDate || '?')
      + ' · brief ' + String(packet.chartBrief || '').length.toLocaleString() + ' chars'
      + ' · trades ' + (packet.allTrades?.length ?? 0)
      + ' · shadow trades ' + (packet.paperTrades?.length ?? 0);
    setStatus('Journal packet loaded.', 'ok');
  } catch (e) {
    setStatus('Packet load failed: ' + (e?.message || e), 'bad');
  }
};

$('copyPacket').onclick = async () => {
  if (!packet) { setStatus('Load the packet first.'); return; }
  await navigator.clipboard.writeText(JSON.stringify(packet, null, 2));
  setStatus('Packet JSON copied (manual fallback).');
};

function uuidPngName(dataUrl) {
  // Colab server (original) requires a Drive-style name; the extension
  // notebook variant accepts the data URL directly. We send a GUID name
  // for compatibility plus the image data itself.
  const c = crypto.randomUUID ? crypto.randomUUID() :
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  return c + '.png';
}

$('analyze').onclick = async () => {
  try {
    if (!imageDataUrl) throw new Error('Capture the chart (or pick an image file) first.');
    if (!packet) {
      setStatus('Loading journal packet…');
      await $('loadPacket').onclick();
      if (!packet) throw new Error('Packet load failed — see status above.');
    }
    const instruction = $('instruction').value.trim() || 'Use AI BRIEF';
    const body = {
      image_name: uuidPngName(imageDataUrl),
      image_data: imageDataUrl,
      instruction,
      journal: packet,
      brief: String(packet.chartBrief || '')
    };
    $('analyze').disabled = true;
    $('jobState').textContent = 'sending to Colab…';
    setStatus('Analyzing. Drive sync is no longer needed — the screenshot is sent with the job. This can take 1–3 minutes on a free GPU…');
    const r = await send({ type: 'startJob', body });
    if (r && !r.ok) throw new Error(r.error || 'Could not start the job.');
  } catch (e) {
    $('analyze').disabled = false;
    setStatus('Start failed: ' + (e?.message || e), 'bad');
  }
};

$('copyResult').onclick = async () => {
  const r = await send({ type: 'getResult' });
  if (r?.update) {
    await navigator.clipboard.writeText(JSON.stringify(r.update, null, 2));
    setStatus('Response JSON copied — journal Paste AI update still accepts it.');
  }
};

$('reapply').onclick = async () => {
  const r = await send({ type: 'applyPending' });
  setStatus(r?.applied
    ? 'Applied to the journal (snapshot ' + (r.snapshotId || '') + ').'
    : 'Not applied: ' + (r?.reason || 'no result pending'), r?.applied ? 'ok' : 'bad');
};

$('clearResult').onclick = async () => {
  await send({ type: 'clearResult' });
  $('resultDetails').hidden = true;
  setStatus('Cleared.');
};

$('saveSettings').onclick = async () => {
  const r = await send({
    type: 'saveSettings',
    tunnelUrl: $('tunnelUrl').value,
    sessionKey: $('sessionKey').value,
    instruction: $('instruction').value
  });
  setStatus(r?.ok ? 'Settings saved in this browser only.' : 'Save failed: ' + (r?.error || ''), r?.ok ? 'ok' : 'bad');
};

$('testConn').onclick = async () => {
  await $('saveSettings').onclick();
  try {
    const { tunnelUrl, sessionKey } = await chrome.storage.local.get(['tunnelUrl', 'sessionKey']);
    const base = String(tunnelUrl || '').replace(/\/+$/, '');
    if (!base || !sessionKey) throw new Error('Enter tunnel URL + key first.');
    const res = await fetch(base + '/jobs/test-probe', { headers: { 'X-Session-Key': sessionKey } });
    // 404 here is GOOD: it means the tunnel + key are accepted and the route exists.
    setStatus(res.status === 404
      ? 'Connection OK — tunnel reachable, key accepted (probe job correctly not found).'
      : 'Tunnel answered HTTP ' + res.status + '. If it is 401/403 the key is wrong; rerunning the notebook server cell issues a new pair.',
      res.status === 404 ? 'ok' : 'bad');
  } catch (e) {
    setStatus('Connection failed: ' + (e?.message || e) + ' — check the tunnel URL (new URL each Colab rerun) and that the server cell is still running.', 'bad');
  }
};

async function showResult(update) {
  $('resultJson').textContent = JSON.stringify(update, null, 2);
  $('resultDetails').hidden = false;
  $('analyze').disabled = false;
  $('jobState').textContent = 'done';
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'state') {
    const s = msg;
    $('jobState').textContent = s.job
      ? 'running · ' + (s.job.jobId || '').slice(0, 8) + '…'
      : (s.hasResult ? 'done' : 'idle');
    if (s.job) { $('analyze').disabled = true; }
    else if (!$('analyze').disabled) { /* keep */ }
    if (s.lastError) setStatus('Error: ' + s.lastError, 'bad');
  } else if (msg.type === 'result') {
    showResult(msg.update);
    setStatus('Analysis ready. Applying to the journal tab…');
  } else if (msg.type === 'applied') {
    setStatus('Applied to the journal' + (msg.isNew ? ' (new snapshot ' + msg.snapshotId + ')' : ' (already present — deduped)') + '. Seq: journal saved via its own appendAIUpdate.', 'ok');
  } else if (msg.type === 'error') {
    $('analyze').disabled = false;
    $('jobState').textContent = 'failed';
    setStatus('Analysis failed: ' + msg.error, 'bad');
  }
});

// Init
(async () => {
  const s = await send({ type: 'getState' });
  if (s?.settings) {
    $('tunnelUrl').value = s.settings.tunnelUrl || '';
    $('sessionKey').value = s.settings.sessionKey || '';
    $('instruction').value = s.settings.instruction || $('instruction').value;
  }
  if (s?.job) { $('analyze').disabled = true; $('jobState').textContent = 'running (resumed view) · ' + (s.job.jobId || '').slice(0, 8) + '…'; }
  if (s?.lastError) setStatus('Last error: ' + s.lastError, 'bad');
  if (s?.hasResult) {
    const r = await send({ type: 'getResult' });
    if (r?.update) showResult(r.update);
  }
  await refreshJournalState();
  await refreshChartState();
  if (!s?.settings?.tunnelUrl) {
    setStatus('Add your Colab tunnel URL + session key under “Connection settings”, capture the chart, load the packet, then Analyze.');
  }
})();
