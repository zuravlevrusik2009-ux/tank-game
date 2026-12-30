#!/usr/bin/env bash
cd "$(dirname "$0")"
if [ ! -d "node_modules" ]; then
    echo "[INFO] Установка зависимостей npm..."
    npm install
fi
echo "[INFO] Запуск игры..."
if command -v xdg-open > /dev/null; then
    xdg-open http://localhost:5173 &
elif command -v open > /dev/null; then
    open http://localhost:5173 &
fi
npm run dev -- --host 0.0.0.0 --port 5173
