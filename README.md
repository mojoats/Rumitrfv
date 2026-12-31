# Qwen chart sidebar

This kit connects a Windows desktop sidebar to a Qwen vision model running in Google Colab. Screenshots and completed JSON responses are stored in Google Drive. The sidebar displays JSON in the journal's AI update format.

## 1. Start Colab

1. Open `Qwen_Chart_Analyst.ipynb` in Google Colab using File → Upload notebook.
2. Choose Runtime → Change runtime type → GPU.
3. Run the cells from top to bottom, stopping before the final Stop cell. Grant Drive access when prompted.
4. Copy the printed tunnel URL and session key. Keep the Colab runtime running.

The default model is Qwen2.5-VL-3B-Instruct. Change `MODEL_ID` in the model cell if you use a compatible Qwen2.5-VL checkpoint. A text-only Qwen model cannot inspect screenshots. Model downloads and GPU availability depend on your Colab account.

## 2. Start Windows

1. Install and sign in to Google Drive for desktop if it is not already running.
2. In My Drive, create a folder named `QwenCharts`. Wait for it to appear in Windows Explorer. Use the same Google account as Colab.
3. Run `Start-Sidebar.cmd` from this folder.
4. Expand Connection settings. Paste the Colab URL and session key, and browse to the local `My Drive\QwenCharts` folder. Select Save settings. The key stays in the running sidebar only.
5. The sidebar stays on the right above other windows. It can be moved by dragging its title bar.

## 3. Analyze and update the journal

1. In the HTML journal, use **Copy AI packet** in its AI tools. In the sidebar, select **Use clipboard**. Alternatively load a JSON packet or journal backup with **Load JSON file**. The included brief was extracted from the linked journal's production brief. The packet's chart brief takes precedence when supplied.
2. Use Windows+Shift+S to select a chart area, then select **Paste image** in the sidebar. Alternatively, **Capture screen** captures the entire virtual desktop and **Choose image** opens an existing image. Use **Preview** to check what will be sent.
3. Edit the chart instruction as needed, then select **Analyze chart**. The sidebar waits for Drive sync and polls Colab while the model runs.
4. Select **Copy JSON** or **Save JSON**. In the journal, use **Paste AI update** or Data & backups → Import AI update. Review the proposed records before confirming. Existing trades and manually marked levels remain under your control.

Screenshots are saved under `My Drive/QwenCharts/screenshots` and successful responses under `My Drive/QwenCharts/responses`. Journal context and the instruction are sent to the Colab session. Only send screenshots and journal context you intend to share with this session.

## Auto-apply to the journal (optional, recommended)

The original flow above ends with manual **Copy JSON → Paste AI update**. The bridge automates that last step without changing the Colab/Drive design:

1. Start `bridge\Start-Journal-Bridge.cmd` (Python 3, standard library only; leave its window open). It listens only on `127.0.0.1:8773`. Optionally set `QWEN_RESPONSES` in that file to your `My Drive\QwenCharts\responses` folder so it also queues every response file Colab writes to Drive, even if the sidebar was closed.
2. Use the patched `Ben_s_Ai_Trade_Journal.html` from this repo (your journal server on `127.0.0.1:8771` must serve the patched file — replace the file it serves and reload the page).
3. Run the normal flow: Sidebar **Analyze chart**. When the result arrives, the sidebar posts it to the bridge (`POST /queue`, best-effort — Copy/Save JSON still work if the bridge is off).
4. The open journal polls the bridge every 5 seconds and applies each queued update through its own **Save AI update** logic (`appendAIUpdate`): duplicate snapshot IDs are skipped, user-marked levels/trades are preserved, and the result is saved to SQLite with the next revision. The journal then acknowledges (`POST /applied`) and the bridge files it under `bridge\bridge-queue\applied\`.

Notes:

- If the journal tab is closed, updates stay queued and apply when you next open it — nothing is lost, and nothing is applied twice (both bridge and journal dedupe by `snapshot_id`).
- Only one journal tab should be open: the journal saves by revision, so applying from a second stale tab will be rejected by the server as designed (reload that tab first).
- Bridge endpoints (all on `127.0.0.1:8773`): `GET /health`, `GET /status`, `GET /pending`, `POST /queue`, `POST /applied`. Your local AI/server can also `POST /queue` a journal-update JSON object to use the same auto-apply path.
- The sidebar's manual **Copy JSON / Save JSON** and the journal's **Paste AI update / Import AI update** are unchanged fallbacks.

## Troubleshooting

- **Screenshot has not synced:** Confirm Drive for desktop is signed in, syncing, and points to the same My Drive folder as Colab. The service waits up to three minutes for the image.
- **Connection failed:** Confirm the Colab server cell is still running and the sidebar has the latest URL and key. Rerunning the server cell creates a new tunnel URL. Restarting the runtime also changes the key.
- **Invalid JSON:** Retry with a shorter instruction and a clearer screenshot. The service rejects malformed model output.
- **Unreadable evidence:** The model should return UNKNOWN or WAIT. It cannot inspect other tabs or verify calendars from this screenshot workflow.
- **PowerShell launch blocked:** Your organization's Windows policy may restrict scripts. Use an approved method to run Sidebar.ps1 or contact your administrator.

Run the final Colab cell to stop the server and tunnel. Drive files remain in place. The sidebar is a topmost desktop window and does not reserve space in the Windows work area.
