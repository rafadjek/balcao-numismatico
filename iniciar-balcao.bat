@echo off
title Balcao Numismatico Omnichannel
cd /d "d:\Projetos Gemini\numismatica\balcao-omnichannel"

echo Iniciando API (porta 3001)...
start "Balcao API" cmd /k "npm run dev:api"

echo Iniciando Web App (porta 3000)...
start "Balcao Web" cmd /k "npm run dev:web"

timeout /t 4 /nobreak >nul
start "" "http://localhost:3000"
