# MNQ Journal AI Console — Chrome / Opera MV3 extension

Runs the whole review **inside the browser**: capture the open OpenMarket chart →
send it with the journal packet to your Colab Qwen tunnel → apply the returned
JSON update in the journal tab. No clipboard copy/paste, no Drive screenshot
sync, no Windows Sidebar, no separate bridge process required.

```
OpenMarket tab ──captureVisibleTab──┐
Journal tab ──packet (content.js)───┼──► side panel ──copied job──► background worker
                                    │        │                          │
                                    │        └── POST /jobs [+ image_data] ──► Colab Qwen (tunnel)
                                    │◄── applyUpdate (content.js → appendAIUpdate) ──┘
```

## Install (Chrome, Edge, Opera, Brave)

1. Open `chrome://extensions` (Opera: `opera://extensions`, Edge: `edge://extensions`).
2. Turn on **Developer mode** (top-right).
3. **Load unpacked** → select the `chrome-mv3/` folder from this repo.
4. Pin the toolbar icon **MNQ Journal AI Console** and click it (or press **Alt+J**) to open the side panel.

> ⚠️ The extension attaches only to `http://127.0.0.1:*` / `http://localhost:*`
> pages (your locally served journal). If your journal server uses another
> host/port, add it under `content_scripts.matches` in `manifest.json` and
> reload the extension.

## One-time setup

1. **Colab** — open the updated `Qwen_Chart_Analyst.ipynb`, pick a GPU runtime,
   run the cells (stop before the Stop cell). Copy the printed **tunnel URL**
   and **session key**. Keep the runtime running.
   - The updated notebook accepts an optional `image_data` field (a `data:` URL),
     so the extension sends the screenshot **directly** — Drive sync is no longer
     on the critical path. The old Drive flow (`image_name`) still works unchanged.
2. **Journal** — serve the patched `Ben_s_Ai_Trade_Journal.html` from this repo
   (the one with `window.__mnqBuildPacket` and the `mnq-journal-ai:apply`
   listener), then reload the journal tab. You should see a small
   “MNQ Journal AI Console attached” badge for a few seconds.
3. **Panel** — open the side panel, expand **Connection settings**, paste the
   tunnel URL + session key, **Save settings**, then **Test connection**
   (a 404 on the probe is the expected “OK”).

## Daily use

1. Open the OpenMarket chart tab and make sure the timeframe/levels you want
   analysed are visible.
2. Open the journal tab (keep **one** journal tab open — the journal saves by
   revision; a second stale tab will be rejected by the server as designed).
3. Click the toolbar icon (or **Alt+J**). In the panel:
   - **Capture open chart tab** (or make the chart tab active first, so the
     capture grabs it), then **Load packet from journal tab**.
   - Edit the instruction if needed → **Analyze chart & apply to journal**.
4. When the GPU finishes, the JSON is applied through the journal's own
   `appendAIUpdate()` — duplicate `snapshot_id`s are skipped, your trades and
   manually marked levels are preserved, and the panel shows the result.
   Closing the panel mid-job is safe: the background worker keeps polling and
   applies the result when the journal tab is (re)opened.

## What changed vs. the old flow

| Step | Before | Now |
|---|---|---|
| Get chart to model | Win+Shift+S → Sidebar → Drive sync → Colab reads file | Panel **Capture** → `image_data` sent with the job |
| Journal context | Copy AI packet → paste into Sidebar | Panel **Load packet** reads it from the journal tab |
| Notebook API | `image_name` (Drive file) required | `image_data` optional & preferred; `image_name` still supported |
| Result back | Copy JSON → Paste AI update (or 8773 bridge poll) | Auto-applied via `appendAIUpdate()`; Copy JSON remains as fallback |
| Process to keep open | Colab + Drive desktop + Sidebar + bridge `.cmd` | **Colab only** |
| The 8773 bridge | Required for auto-apply | Optional legacy path — still works if you run it |

Manual fallbacks are unchanged: journal **Paste AI update / Import AI update**
still accept any JSON the panel copies out.

## Troubleshooting

- **“no journal tab open / not detected”** — open the journal, reload the tab
  once (content scripts attach on load), keep only one journal tab open.
- **Capture grabs the wrong tab** — `captureVisibleTab` captures the *active*
  tab of that window; activate the chart tab first, then capture.
- **401 / connection failed** — the tunnel dies when the Colab cell reruns or
  the runtime idles out. Rerun the server cell, copy the new URL + key into
  Connection settings.
- **Applied but “already present”** — dedup by `snapshot_id` worked as
  designed; nothing was doubled.
- **Opera** — MV3 side panel is supported in current Opera; if `Alt+J` clashes
  with a browser/OS shortcut, click the toolbar icon instead.

## Files

- `manifest.json` — MV3 manifest (sidePanel, storage, scripting, tabs; host: localhost + openmarket.xyz + `*.trycloudflare.com`).
- `background.js` — service worker: `/jobs` submit + poll, settings, apply relay.
- `content-journal.js` — journal-page bridge (packet out, update in) + attach badge.
- `sidepanel.html` / `sidepanel.js` — the console UI.
- `icons/` — toolbar/action icons.
