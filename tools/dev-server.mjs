// Local server for development and the e2e test: runs the Worker in Node with an in-memory KV and
// serves a small fixture shop. Without CLOTHSY_API_KEY in the environment it stays in mock mode;
// FAKE_CLOTHSY=1 runs it live against a local stand-in that spends nothing.
// usage: node tools/dev-server.mjs [port]
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import worker from '../worker/src/index.js'
import { fakeClothsy } from './fake-clothsy.mjs'

const PORT = Number(process.argv[2] || process.env.PORT || 8787)
const SHOP = fileURLToPath(new URL('../tests/fixtures/shop/', import.meta.url))
const TYPES = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' }

function memoryKV() {
  const store = new Map()
  return {
    async get(k) { return store.get(k)?.value ?? null },
    async getWithMetadata(k) { const e = store.get(k); return e ? { value: e.value, metadata: e.metadata } : { value: null, metadata: null } },
    async put(k, value, opts = {}) { store.set(k, { value, metadata: opts.metadata }) },
    async delete(k) { store.delete(k) },
  }
}
const deps = process.env.FAKE_CLOTHSY ? { fetchImpl: fakeClothsy(), sleep: async () => {} } : {}
const env = { CACHE: memoryKV(), APP_TOKEN: process.env.APP_TOKEN || 'dev-token', CLOTHSY_API_KEY: process.env.FAKE_CLOTHSY ? 'fake' : process.env.CLOTHSY_API_KEY || '', CREDIT_FLOOR: process.env.CREDIT_FLOOR || '10', PER_INSTALL_DAILY: process.env.PER_INSTALL_DAILY || '12' }

createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  if (url.pathname.startsWith('/shop/')) {
    const file = normalize(join(SHOP, url.pathname.slice('/shop/'.length) || 'index.html'))
    if (!file.startsWith(SHOP)) { res.writeHead(403).end(); return }
    try { const body = await readFile(file.endsWith('/') ? join(file, 'index.html') : file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }).end(body) }
    catch { res.writeHead(404).end('not found') }
    return
  }
  const chunks = []; for await (const c of req) chunks.push(c)
  const body = chunks.length ? Buffer.concat(chunks) : undefined
  const response = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body }), env, {}, deps)
  res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()))
}).listen(PORT, '127.0.0.1', () => process.stdout.write(`fitting room server on http://127.0.0.1:${PORT} (${env.CLOTHSY_API_KEY ? 'live' : 'mock'} mode), shop at /shop/\n`))
