import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { PRODUCTION_API_URLS } from './src/apiServers.js'

// Open the TLS connection to the API while the JS bundle is still
// downloading, so the first /auth/me does not pay DNS + TCP + TLS on top.
function preconnectApi(apiUrl) {
  let origin = ''
  try { origin = apiUrl ? new URL(apiUrl).origin : '' } catch { origin = '' }
  return {
    name: 'preconnect-api',
    transformIndexHtml() {
      if (!origin) return []
      return [
        { tag: 'link', attrs: { rel: 'preconnect', href: origin, crossorigin: 'use-credentials' }, injectTo: 'head' },
        { tag: 'link', attrs: { rel: 'dns-prefetch', href: origin }, injectTo: 'head' },
      ]
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    // Same choice as api.js: VITE_API_URLS, else the dev URL, else the repo's list.
    plugins: [react(), preconnectApi(
      env.VITE_API_URLS?.split(',')[0]?.trim()
        || (mode === 'development' ? env.VITE_API_URL?.trim() : PRODUCTION_API_URLS[0]),
    )],
    build: {
      rollupOptions: {
        output: {
          // React + router change far less often than app code: as their own
          // file they stay in the browser cache across our deploys.
          manualChunks: {
            vendor: ['react', 'react-dom', 'react-router-dom'],
          },
        },
      },
    },
  }
})
