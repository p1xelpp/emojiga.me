@echo off
setlocal
cd /d "%~dp0"

where py >nul 2>nul
if not errorlevel 1 goto use_py

where python >nul 2>nul
if errorlevel 1 goto missing_python
python build_bin.py
exit /b %errorlevel%

:use_py
py -3 build_bin.py
exit /b %errorlevel%

:missing_python
echo Python 3 is required to build the Windows executable.
exit /b 1