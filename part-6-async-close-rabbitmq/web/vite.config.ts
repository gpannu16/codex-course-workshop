import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = Number(process.env.API_PORT ?? 3106);
const webPort = Number(process.env.WEB_PORT ?? 5106);
const notificationPort = Number(process.env.NOTIFICATION_PORT ?? 3206);
const apiOrigin = `http://localhost:${apiPort}`;
const notificationOrigin = `http://localhost:${notificationPort}`;

export default defineConfig({
  plugins: [react()],
  server: {
    port: webPort,
    strictPort: true,
    proxy: {
      '/api': apiOrigin,
      '/socket.io': { target: notificationOrigin, ws: true },
    },
  },
});
