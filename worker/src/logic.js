// Pure decisions for the try-on server, kept apart from I/O so they can be unit tested.

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024
export const IMAGE_TYPES = ['image/jpeg', 'image/png']
export const MAX_TITLE = 120
export const POLL_EVERY_MS = 2500
export const POLL_GIVE_UP_MS = 150000
export const IMAGE_ID_TTL_S = 23 * 3600        // Clothsy keeps uploads for 24 hours
export const RESULT_TTL_S = 30 * 24 * 3600     // our copy of a finished try-on
const KEY_RE = /^[a-f0-9]{64}$/
const IMAGE_ID_RE = /^(img_[A-Za-z0-9._-]{8,600}|mock_[a-f0-9]{64})$/
const INSTALL_RE = /^[A-Za-z0-9-]{8,64}$/

export async function sha256Hex(data) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// One result per (person photo, garment photo) pair. The same key doubles as the Idempotency-Key,
// so a retry after a timeout returns the try-on already started instead of paying for a new one.
export async function resultKey(personKey, garmentKey) {
  return sha256Hex(`${personKey}|${garmentKey}`)
}

export function checkImage(contentType, size) {
  const type = (contentType || '').split(';')[0].trim().toLowerCase()
  if (!IMAGE_TYPES.includes(type)) return { ok: false, code: 'UNSUPPORTED_IMAGE', error: 'Send a JPEG or PNG image.' }
  if (!size) return { ok: false, code: 'EMPTY_IMAGE', error: 'The image is empty.' }
  if (size > MAX_IMAGE_BYTES) return { ok: false, code: 'IMAGE_TOO_LARGE', error: 'The image is larger than 4 MB.' }
  return { ok: true, type }
}

export function parseTryon(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Send a JSON body.' }
  const { personImageId, garmentImageId, personKey, garmentKey, title, consent } = body
  if (consent !== true) return { ok: false, code: 'CONSENT_REQUIRED', error: 'The shopper has to confirm they are an adult and agree to the try-on.' }
  if (!IMAGE_ID_RE.test(personImageId || '') || !IMAGE_ID_RE.test(garmentImageId || '')) return { ok: false, error: 'Upload both images first.' }
  if (!KEY_RE.test(personKey || '') || !KEY_RE.test(garmentKey || '')) return { ok: false, error: 'Image keys must be SHA-256 hex.' }
  const cleanTitle = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) : ''
  return { ok: true, value: { personImageId, garmentImageId, personKey, garmentKey, title: cleanTitle } }
}

export const validInstall = (id) => INSTALL_RE.test(id || '')

// Live try-ons are refused once the account is down to the reserve kept for the judges' demo,
// and once one install has used its share for the day. Cached results are always free.
export function budgetVerdict({ credits, floor, usedToday, perInstallDaily }) {
  if (credits !== null && credits <= floor) return { ok: false, code: 'BUDGET_RESERVED', error: 'Try-ons are paused for now. Saved results still work.' }
  if (usedToday >= perInstallDaily) return { ok: false, code: 'DAILY_LIMIT', error: `You have used today's ${perInstallDaily} try-ons. Saved results still work.` }
  return { ok: true }
}

export const dayStamp = (now) => new Date(now).toISOString().slice(0, 10)
