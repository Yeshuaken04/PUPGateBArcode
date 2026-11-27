@echo off
title PUP Bataan Barrier Hardware Bridge (Cloud Controller Plus B)
cd /d %~dp0
if not exist "hardware-bridge\config.env" (
  copy "hardware-bridge\config.env.example" "hardware-bridge\config.env" >nul
)
echo Starting PUP Bataan Cloud Controller Hardware Bridge...
node hardware-bridge\server.js
pause
