import { defineConfig } from "vite";

// Конфигурация Vite для проекта на Three.js.
// Плагины из шаблона (React, Tailwind, сборка в один файл) не нужны: в src чистые ES-модули,
// стили — обычный CSS в index.html, сборка остаётся обычной (index.html + assets/*.js).
export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
  },
  preview: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
  },
});
