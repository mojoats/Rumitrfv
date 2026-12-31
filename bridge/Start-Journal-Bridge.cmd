@echo off
REM Journal auto-apply bridge: queue Colab Qwen JSON for the journal at 127.0.0.1:8771
REM Leave this window open while you work. Ctrl+C stops it.
REM Optional: also queue every new file Colab writes to Drive responses.
REM   set QWEN_RESPONSES=C:\Users\YourName\My Drive\QwenCharts\responses
setlocal
cd /d "%~dp0"
where python >nul 2>nul && set PY=python || set PY=py
if defined QWEN_RESPONSES (
  %PY% journal_bridge.py --watch-drive "%QWEN_RESPONSES%"
) else (
  %PY% journal_bridge.py
)
pause
