import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { loadEnv, type Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { handleLlm, type ProxyEnv } from '../api/llm.ts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

/**
 * Dev only: serve /api/llm with the same handler Vercel runs, reading LLM_*
 * from the repo-root .env files (.env.local is gitignored). Only the
 * LLM_ prefix is loaded, and the client only ever sees VITE_* variables.
 */
function devLlmProxy(): Plugin {
  return {
    name: 'chronoimage-dev-llm-proxy',
    apply: 'serve',
    configureServer(server) {
      const loaded = loadEnv(server.config.mode, repoRoot, 'LLM_')
      const env: ProxyEnv = {
        LLM_API_KEY: loaded.LLM_API_KEY,
        LLM_BASE_URL: loaded.LLM_BASE_URL,
        LLM_MODEL: loaded.LLM_MODEL,
        LLM_DISABLED: loaded.LLM_DISABLED,
      }
      server.middlewares.use('/api/llm', (req, res, next) => {
        const headers = new Headers()
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === 'string') headers.set(name, value)
          else if (Array.isArray(value)) headers.set(name, value.join(', '))
        }
        const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
        const init = {
          method: req.method,
          headers,
          body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : undefined,
          duplex: 'half',
        } as RequestInit
        // Same URL the browser used, so the proxy's same-origin check sees the real host.
        handleLlm(new Request(`http://${req.headers.host ?? 'localhost'}/api/llm`, init), env)
          .then(async response => {
            res.statusCode = response.status
            response.headers.forEach((value, name) => res.setHeader(name, value))
            res.end(Buffer.from(await response.arrayBuffer()))
          })
          .catch(next)
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
  plugins: [react(), devLlmProxy()],
  test: {
    globals: true,
    environment: 'node',
  },
})
