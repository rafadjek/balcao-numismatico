@echo off
title Balcao (desenvolvimento)
cd /d "%~dp0"
echo Abrindo a tela de desenvolvimento em http://127.0.0.1:5173 ...
start "Balcao Web" cmd /k "npm.cmd run dev:web"
timeout /t 5 /nobreak >nul
start "" "http://127.0.0.1:5173"
