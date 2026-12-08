// Talks to the Fitting Room server. The Clothsy key lives there, never in the extension.
import { CONFIG } from '../config.js'

export class ApiError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

async function installId() {
  const { installId: id } = await chrome.storage.local.get('installId')
  if (id) return id
  const fresh = crypto.randomUUID()
  await chrome.storage.local.set({ installId: fresh })
  return fresh
}

async function request(path, init = {}) {
  const headers = { 'X-App-Token': CONFIG.appToken, 'X-Install-Id': await installId(), ...init.headers }
  let res
  try { res = await fetch(`${CONFIG.serverUrl}${path}`, { ...init, headers }) } catch { throw new ApiError('OFFLINE', 'The fitting room server cannot be reached. Check your connection.') }
  if (path.startsWith('/result/')) {
    if (!res.ok) throw new ApiError('NOT_FOUND', 'That try-on is no longer saved.')
    return res.blob()
  }
  const body = await res.json().catch(() => null)
  if (!body?.success) throw new ApiError(body?.code || 'ERROR', body?.error || `The server answered ${res.status}.`)
  return body.data
}

export const health = () => request('/health')
/** @returns {Promise<{ key: string, id: string }>} */
export const uploadImage = (blob) => request('/image', { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob })
/** @returns {Promise<{ key: string, cached: boolean, mock?: boolean }>} */
export const startTryon = (body) => request('/tryon', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, consent: true }) })
export const resultImage = (key) => request(`/result/${key}`)
/** @returns {Promise<{ id: string, url: string }>} a link anyone can open; only real try-ons can be shared */
export const createShare = (key, items) => request('/share', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, items }) })
export const deleteShare = (id) => request(`/share/${id}`, { method: 'DELETE' })
/** A "which one should I get?" link for 2 to 4 real looks. @returns {Promise<{ id: string, url: string }>} */
export const createPoll = (options) => request('/poll', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ options }) })
/** @returns {Promise<{ votes: number[], voters: number }>} */
export const pollTally = (id) => request(`/poll/${id}`)
export const deletePoll = (id) => request(`/poll/${id}`, { method: 'DELETE' })
