import { defineConfig } from "vite";

// Стандартная конфигурация Vite для проекта на Three.js.
// Плагины из шаблона (React, Tailwind, сборка в один файл) убраны: в src чистые ES-модули,
// стили — обычный CSS в index.html, а сборка остаётся обычной (index.html + assets/*.js).
export default defineConfig({
  server: {
    host: true, // 0.0.0.0 — чтобы внешний прокси песочницы доставал dev-сервер
    port: 5173,
    // Прокси песочницы обращается к серверу по своему домену, и Vite (с 6.x) отвечает 403 «Blocked request» на
    // незнакомый заголовок Host — снаружи это выглядит как пустая/тёмная страница. Разрешаем любые Host: доступа
    // извне у порта нет, а внутри песочницы это штатный режим разработки.
    allowedHosts: true,
  },
  preview: {
    host: true,
    port: 5173,
    allowedHosts: true,
  },
});
