@echo off
chcp 65001 >nul
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8
setlocal EnableDelayedExpansion
title ReadFluently - Streaming AI Speech Server
cd /d "%~dp0"

echo.
echo  =====================================================
echo   ReadFluently -- Vosk streaming speech server
echo   Low-latency EN/FR reading trainer (offline, CPU)
echo  =====================================================
echo.

where python >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python was not found in PATH.
    echo Install Python 3.9-3.12 from https://www.python.org/downloads/
    echo Enable "Add Python to PATH", then reopen this window.
    pause
    exit /b 1
)
python --version

echo.
echo [INFO] Installing dependencies...
python -m pip install --disable-pip-version-check -r requirements.txt
if errorlevel 1 (
    echo [ERROR] Dependency installation failed. See the pip error above.
    pause
    exit /b 1
)

if not exist models mkdir models

call :get_model vosk-model-small-en-us-0.15
if errorlevel 1 goto :dl_failed
call :get_model vosk-model-small-fr-0.22
if errorlevel 1 goto :dl_failed

echo.
echo [INFO] Starting ReadFluently server...
echo        Browser URL: http://localhost:8080
echo        Press Ctrl+C here to stop the server.
echo.
python -u server.py
set SERVER_EXIT=%ERRORLEVEL%
if not "%SERVER_EXIT%"=="0" (
    echo [ERROR] Server exited with code %SERVER_EXIT%. Review the output above.
) else (
    echo [INFO] Server stopped.
)
pause
exit /b %SERVER_EXIT%

:dl_failed
echo.
echo [ERROR] Model download failed. Check your internet connection and retry.
echo         You can also download manually from https://alphacephei.com/vosk/models
echo         and unzip into the "models" folder.
pause
exit /b 1

:get_model
set "MNAME=%~1"
if exist "models\%MNAME%\am" (
    echo [OK] Model %MNAME% already present.
    exit /b 0
)
echo [INFO] Downloading %MNAME% ...
curl -L --fail --retry 3 -o "models\%MNAME%.zip" "https://alphacephei.com/vosk/models/%MNAME%.zip"
if errorlevel 1 (
    if exist "models\%MNAME%.zip" del "models\%MNAME%.zip"
    exit /b 1
)
echo [INFO] Extracting %MNAME% ...
tar -xf "models\%MNAME%.zip" -C models
if errorlevel 1 (
    powershell -NoProfile -Command "Expand-Archive -Force 'models\%MNAME%.zip' 'models'"
    if errorlevel 1 exit /b 1
)
del "models\%MNAME%.zip"
exit /b 0