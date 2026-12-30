@echo off
title Tank Game Launcher
cd /d "%~dp0"
if not exist node_modules (
    echo [INFO] Установка зависимостей npm...
    call npm install
)
echo [INFO] Запуск сервера и открытие игры в браузере...
start http://localhost:5173
call npm run dev -- --host 0.0.0.0 --port 5173
