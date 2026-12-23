@echo off
rem Double-click to run Veridair with live data. The README says what it needs.
title Veridair
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File tasks.ps1 live
if errorlevel 1 pause
