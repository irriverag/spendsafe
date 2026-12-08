@echo off
cd /d "%~dp0"
start "" http://127.0.0.1:4380
node --no-warnings src\server.mjs
