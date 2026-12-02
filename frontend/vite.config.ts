import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')

  const gatewayTarget = env.VITE_GATEWAY_PROXY_TARGET || 'http://127.0.0.1:8000'
  const taskTarget = env.VITE_TASK_PROXY_TARGET || 'http://127.0.0.1:8001'
  const workerTarget = env.VITE_WORKER_PROXY_TARGET || 'http://127.0.0.1:8002'

  return {
    plugins: [react(), tailwindcss()],
    build: {
      rolldownOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules/three/')) return 'three-vendor'
            if (id.includes('@react-three/fiber') || id.includes('@react-three/drei')) return 'r3f-vendor'
            if (id.includes('framer-motion')) return 'motion-vendor'
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) return 'react-vendor'
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api/gateway': {
          target: gatewayTarget,
          rewrite: (path) => path.replace(/^\/api\/gateway/, ''),
          changeOrigin: true,
        },
        '/api/task': {
          target: taskTarget,
          rewrite: (path) => path.replace(/^\/api\/task/, ''),
          changeOrigin: true,
        },
        '/api/worker': {
          target: workerTarget,
          rewrite: (path) => path.replace(/^\/api\/worker/, ''),
          changeOrigin: true,
        },
      },
    },
  }
})
