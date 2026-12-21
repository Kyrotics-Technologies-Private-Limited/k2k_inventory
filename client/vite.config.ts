import { defineConfig, loadEnv } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { validateClientEnv } from './src/services/firebase/env'

// https://vite.dev/config/
export default defineConfig(({ command, mode, isPreview }) => {
  const env = loadEnv(mode, process.cwd())
  const serverPort = mode === 'testing' && command === 'serve'
    ? loadEnv(mode, fileURLToPath(new URL('../server/', import.meta.url)), 'PORT').PORT
    : undefined
  if (command === 'build' || (!isPreview && !process.env.VITEST)) {
    validateClientEnv(mode, env, { requireRemoteBackendUrl: command === 'build' })
  }

  return {
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            "vendor-react": ["react", "react-dom", "react-router-dom"],
            "vendor-firebase": ["firebase/app", "firebase/auth"],
            "vendor-charts": ["recharts"],
          },
        },
      },
    },
    server: {
      proxy: {
        '/api': {
          target: env.VITE_LOCAL_BACKEND_URL || `http://127.0.0.1:${serverPort || 8080}`,
          changeOrigin: true,
          configure: (proxy) => {
            proxy.on('error', (_err, _req, res) => {
              if ('writeHead' in res && !res.headersSent) {
                res.writeHead(502, { 'x-vite-proxy-error': '1' });
                res.end();
              }
            });
          },
        },
      },
    },
  }
})
