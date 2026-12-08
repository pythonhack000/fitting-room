// Thin client for the Clothsy AI try-on API. Runs only on the server: the key never reaches the extension.
import { POLL_EVERY_MS, POLL_GIVE_UP_MS } from './logic.js'

export const API_BASE = 'https://api.clothsyai.fabricvton.com/api/v1'
const RETRYABLE = new Set([429, 500, 502, 503])
const MAX_ATTEMPTS = 3

export class ClothsyError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code }
}

async function readError(res) {
  try { const j = await res.json(); return new ClothsyError(res.status, j.code || 'UNKNOWN', j.error || `Clothsy answered ${res.status}`) }
  catch { return new ClothsyError(res.status, 'UNKNOWN', `Clothsy answered ${res.status}`) }
}

export function makeClothsy(apiKey, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now() } = {}) {
  const auth = { Authorization: `Bearer ${apiKey}` }

  // retries the codes the docs call safe to retry; the same Idempotency-Key never charges twice
  async function call(path, init) {
    for (let attempt = 1; ; attempt++) {
      const res = await fetchImpl(`${API_BASE}${path}`, { ...init, headers: { ...auth, ...init?.headers } })
      if (res.ok) return res.json()
      if (!RETRYABLE.has(res.status) || attempt >= MAX_ATTEMPTS) throw await readError(res)
      const wait = Number(res.headers.get('Retry-After')) * 1000 || POLL_EVERY_MS * attempt
      await sleep(wait)
    }
  }

  return {
    credits: async () => (await call('/account', { method: 'GET' })).credits,

    upload: async (bytes, type) => {
      const form = new FormData()
      form.append('file', new Blob([bytes], { type }), type === 'image/png' ? 'image.png' : 'image.jpg')
      return (await call('/images', { method: 'POST', body: form })).id
    },

    // starts a try-on and polls until it finishes; returns the result image URL (valid 24 hours)
    run: async ({ personImageId, garmentImageId, title, idempotencyKey }) => {
      const started = await call('/tryons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ personImageId, garmentImageId, ...(title ? { title } : {}), consent: true }),
      })
      const until = now() + POLL_GIVE_UP_MS
      while (now() < until) {
        const t = await call(`/tryons/${encodeURIComponent(started.id)}`, { method: 'GET' })
        if (t.status === 'success') return t.resultUrl
        if (t.status === 'failed') throw new ClothsyError(422, 'TRYON_FAILED', t.message || 'That try-on did not finish.')
        await sleep(POLL_EVERY_MS)
      }
      throw new ClothsyError(504, 'TIMEOUT', 'The try-on is taking too long. Try again in a minute.')
    },
  }
}
