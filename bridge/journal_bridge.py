#!/usr/bin/env python3
"""
Journal auto-apply bridge (original design, last step automated).

Flow kept from the original kit:
  Sidebar.ps1 -> Google Drive QwenCharts/screenshots -> Colab Qwen (/jobs)
              -> JSON result (also saved by Colab to QwenCharts/responses)

New last step:
  Sidebar (or the Drive responses watcher in this script) -> POST /queue here
  -> journal page at http://127.0.0.1:8771/ polls GET /pending every 5s
  -> journal applies the update with its own appendAIUpdate()
     (so SQLite revision handling, dedup and rendering stay in the journal)
  -> journal POSTs /applied, and the file moves queue/ -> applied/.

Standard library only. Binds to 127.0.0.1 only. No internet access needed.
"""
import argparse
import json
import re
import threading
import time
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

UPDATE_KEYS = ("predictions", "ai_history", "ai_changes", "calendar_reviews",
               "preliminary_reviews", "market_snapshots", "paper_trades")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
SID_RE = re.compile(r"[^A-Za-z0-9_.-]+")


def log(*args):
    print(f"[{datetime.now().isoformat(timespec='seconds')}]", *args, flush=True)


def validate_update(raw):
    """Return (update, snapshot_id) or raise ValueError with a human message."""
    if not isinstance(raw, dict):
        raise ValueError("Expected a JSON object.")
    update = raw.get("update") if isinstance(raw.get("update"), dict) else raw
    if not isinstance(update, dict):
        raise ValueError("Expected an AI update object.")
    if not any(isinstance(update.get(k), list) for k in UPDATE_KEYS) and not update.get("market_data"):
        raise ValueError("Expected an AI update with reviews or market data.")
    for k in UPDATE_KEYS:
        if not isinstance(update.get(k), list):
            update[k] = []
    snaps = update.get("market_snapshots") or []
    if not snaps:
        # Original Colab server always returns one snapshot; without it the
        # journal decision panel cannot show the review. Reject early.
        raise ValueError("AI update has no market_snapshots record; not queued.")
    snap = snaps[0]
    if not isinstance(snap, dict):
        raise ValueError("market_snapshots[0] is not an object.")
    sid = snap.get("snapshot_id")
    if not isinstance(sid, str) or not sid.strip():
        raise ValueError("market snapshot has no snapshot_id.")
    et_date = snap.get("et_date") or ""
    if not DATE_RE.match(str(et_date)):
        raise ValueError(f"snapshot et_date must be YYYY-MM-DD, got {et_date!r}.")
    if str(et_date) > date.today().isoformat():
        raise ValueError(f"snapshot et_date {et_date} is in the future.")
    if snap.get("verdict") not in ("WAIT", "VALID", "INVALID", "NO TRADE"):
        snap["verdict"] = "WAIT"
    if snap.get("bias") not in ("Bullish", "Bearish", "Neutral", "UNKNOWN"):
        snap["bias"] = "UNKNOWN"
    return update, sid.strip()


class Bridge:
    def __init__(self, queue_dir: Path):
        self.queue_dir = queue_dir
        self.pending_dir = queue_dir / "queue"
        self.applied_dir = queue_dir / "applied"
        self.pending_dir.mkdir(parents=True, exist_ok=True)
        self.applied_dir.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()

    @staticmethod
    def _filename(sid: str) -> str:
        return SID_RE.sub("-", sid).strip("-") + ".json"

    def _exists(self, sid: str) -> bool:
        name = self._filename(sid)
        return (self.pending_dir / name).exists() or (self.applied_dir / name).exists()

    def queue_update(self, raw, source="sidebar"):
        update, sid = validate_update(raw)
        with self.lock:
            if self._exists(sid):
                return sid, False
            target = self.pending_dir / self._filename(sid)
            tmp = target.with_suffix(".tmp")
            tmp.write_text(json.dumps(update, indent=2, ensure_ascii=False), encoding="utf-8")
            tmp.replace(target)
        log(f"queued   {sid}  (source={source})")
        return sid, True

    def pending_updates(self):
        out = []
        for path in sorted(self.pending_dir.glob("*.json"), key=lambda p: p.stat().st_mtime):
            try:
                out.append(json.loads(path.read_text(encoding="utf-8")))
            except Exception as exc:  # half-synced Drive file etc.
                log(f"skip unreadable pending file {path.name}: {exc}")
        return out

    def mark_applied(self, sid: str) -> bool:
        name = self._filename(sid)
        src, dst = self.pending_dir / name, self.applied_dir / name
        with self.lock:
            if not src.exists():
                return dst.exists()
            src.replace(dst)
        log(f"applied  {sid}")
        return True

    def status(self):
        return {
            "pending": len(list(self.pending_dir.glob("*.json"))),
            "applied": len(list(self.applied_dir.glob("*.json"))),
        }


def watch_drive(bridge: Bridge, folder: Path, interval: float):
    """Queue new Colab responses from Drive (fallback if Sidebar didn't POST)."""
    seen = set()
    while True:
        try:
            if folder.is_dir():
                for path in sorted(folder.glob("*.json")):
                    if path.name in seen or path.stat().st_size == 0:
                        continue
                    try:
                        raw = json.loads(path.read_text(encoding="utf-8"))
                        bridge.queue_update(raw, source=f"drive:{path.name}")
                        seen.add(path.name)
                    except Exception:
                        pass  # still syncing / not an update file; retry next pass
        except Exception as exc:
            log(f"drive watcher error: {exc}")
        time.sleep(interval)


def make_handler(bridge: Bridge):
    class Handler(BaseHTTPRequestHandler):
        server_version = "JournalBridge/1.0"

        # --- helpers -------------------------------------------------
        def _cors(self):
            origin = self.headers.get("Origin", "")
            if origin.startswith(("http://127.0.0.1", "http://localhost")):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")

        def _json(self, code, obj):
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self._cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _body(self):
            length = int(self.headers.get("Content-Length") or 0)
            if length > 2_000_000:
                raise ValueError("Request body too large.")
            raw = self.rfile.read(length) if length else b""
            return json.loads(raw.decode("utf-8")) if raw else {}

        def log_message(self, fmt, *args):  # keep console quiet-ish
            pass

        # --- routes --------------------------------------------------
        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_GET(self):
            path = urlparse(self.path).path
            try:
                if path in ("/health", "/status"):
                    self._json(200, {"ok": True, "bridge": "journal-bridge/1.0", **bridge.status()})
                elif path == "/pending":
                    self._json(200, {"updates": bridge.pending_updates()})
                else:
                    self._json(404, {"error": "Not found. Routes: /health /status /pending /queue /applied"})
            except Exception as exc:
                self._json(500, {"error": str(exc)})

        def do_POST(self):
            path = urlparse(self.path).path
            try:
                body = self._body()
                if path == "/queue":
                    sid, created = bridge.queue_update(body, source="http")
                    self._json(200, {"ok": True, "snapshot_id": sid, "queued": created,
                                      "duplicate": not created})
                elif path == "/applied":
                    sid = str(body.get("snapshot_id") or "")
                    if not sid:
                        raise ValueError("snapshot_id is required.")
                    self._json(200, {"ok": True, "snapshot_id": sid,
                                      "applied": bridge.mark_applied(sid)})
                else:
                    self._json(404, {"error": "Not found. Routes: /health /status /pending /queue /applied"})
            except ValueError as exc:
                self._json(400, {"error": str(exc)})
            except Exception as exc:
                self._json(500, {"error": str(exc)})

    return Handler


def main():
    ap = argparse.ArgumentParser(description="Queue Colab Qwen JSON updates for auto-apply in the MNQ journal.")
    ap.add_argument("--port", type=int, default=8773)
    ap.add_argument("--queue-dir", type=Path, default=Path(__file__).with_name("bridge-queue"))
    ap.add_argument("--watch-drive", type=Path, default=None,
                    help=r'Optional responses folder, e.g. "C:\Users\you\My Drive\QwenCharts\responses"')
    ap.add_argument("--interval", type=float, default=5.0, help="Drive watcher poll seconds (default 5)")
    args = ap.parse_args()

    bridge = Bridge(args.queue_dir)
    if args.watch_drive:
        threading.Thread(target=watch_drive, args=(bridge, args.watch_drive, args.interval),
                         daemon=True).start()
        log(f"watching Drive responses: {args.watch_drive}")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(bridge))
    log(f"journal bridge listening on http://127.0.0.1:{args.port}  queue={args.queue_dir}")
    log("Leave this window open. The journal at 127.0.0.1:8771 polls /pending every 5s.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("stopped.")


if __name__ == "__main__":
    main()
