import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Where the dev server forwards API calls. In docker-compose the API is the
// `server` service; outside Docker it is the local server on port 4000.
const apiTarget = process.env.VITE_PROXY_TARGET || 'http://localhost:4000'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    host: true, // Listen on all network interfaces
    port: 3000,
    strictPort: true,
    // The browser calls the API on the page's own origin (see
    // src/utils/apiConfig.ts), so the UI works from any machine that can reach
    // this port. These routes forward to the API server; `ws: true` carries the
    // GraphQL subscriptions (graphql-ws) on /graphql.
    proxy: {
      '/graphql': { target: apiTarget, changeOrigin: true, ws: true },
      '/api': { target: apiTarget, changeOrigin: true },
    },
  },
  build: {
    rollupOptions: {
      output: {
        // Split large, rarely-changing libraries into their own cached chunks.
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          apollo: ['@apollo/client', 'graphql', 'graphql-ws'],
          charts: ['chart.js', 'react-chartjs-2'],
        },
      },
    },
  },
  define: {
    'process.env.GITHUB_TOKEN': JSON.stringify(process.env.VITE_GITHUB_TOKEN),
    'process.env.GITHUB_ENTERPRISE_NAME': JSON.stringify(process.env.VITE_GITHUB_ENTERPRISE_NAME)
  }
})
