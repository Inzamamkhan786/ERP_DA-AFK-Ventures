import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // listen on all network interfaces so others on the same Wi-Fi/LAN can open http://<this-machine-ip>:5173
    host: true,
    // the browser only ever talks to :5173; /api calls are forwarded to the backend (uploads included)
    proxy: {
      '/api': {
        target: 'http://localhost:5006',
        // keep the live-update event stream open (segregation → warehouse stock, etc.)
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes, req) => {
            if (req.url?.startsWith('/api/events')) {
              proxyRes.headers['cache-control'] = 'no-cache, no-transform';
              proxyRes.headers['x-accel-buffering'] = 'no';
            }
          });
        },
      },
    },
  },
})