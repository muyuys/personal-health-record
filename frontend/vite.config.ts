import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localConfig } from './src/config/local';

// 开发期把 /api 与 /files 代理到 FastAPI 后端；代理地址取自本地运行配置。
// 可用 env HEALTH_API_BASE 覆盖，例如指向旧 http.server。
const BACKEND = process.env.HEALTH_API_BASE || localConfig.backendProxy;

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: BACKEND, changeOrigin: true },
      '/files': { target: BACKEND, changeOrigin: true },
    },
  },
});
