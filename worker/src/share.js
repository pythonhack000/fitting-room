// Shared looks: a private-by-link page for one finished try-on, with the pieces and where to buy them.
// Only real try-ons stored on the server can be shared; previews never leave the shopper's computer.
import { formatPrice } from '../../extension/src/detect.js'
import { totalPrice } from '../../extension/src/rack.js'

export const SHARE_ID_RE = /^[A-Za-z0-9_-]{22}$/
export const KEY_RE = /^[a-f0-9]{64}$/
const MAX_PIECES = 4, MAX_TITLE = 120, MAX_SHOP = 60, MAX_URL = 2000

/** 128 random bits, base64url: unguessable, so the link itself is the permission to look. */
export function newShareId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const clip = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const webUrl = (v) => {
  if (typeof v !== 'string' || v.length > MAX_URL) return ''
  try { const u = new URL(v); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '' } catch { return '' }
}
const cleanPrice = (p) => {
  const amount = Number(p?.amount)
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1e7) return null
  const currency = typeof p.currency === 'string' && /^[A-Z]{0,3}$/.test(p.currency) ? p.currency : ''
  return { amount, currency }
}

/** The pieces of a look as plain, bounded text and web links only. */
export const cleanItems = (items) => (Array.isArray(items) ? items.slice(0, MAX_PIECES) : [])
  .map((it) => ({ title: clip(it?.title, MAX_TITLE) || 'Garment', shop: clip(it?.shop, MAX_SHOP), price: cleanPrice(it?.price), pageUrl: webUrl(it?.pageUrl) }))

/** Validates a share request. Shop text is kept as plain text and escaped when the page is built. */
export function parseShare(body) {
  if (!body || typeof body !== 'object' || !KEY_RE.test(body.key || '')) return { ok: false, error: 'Share a saved try-on.' }
  const clean = cleanItems(body.items)
  if (!clean.length) return { ok: false, error: 'Name at least one piece.' }
  return { ok: true, value: { key: body.key, items: clean } }
}

/** The list items naming each piece, linked to its shop page. */
export function pieceRows(items) {
  return items.map((it) => {
    const name = it.pageUrl ? `<a href="${escapeHtml(it.pageUrl)}" rel="noopener noreferrer nofollow">${escapeHtml(it.title)}</a>` : escapeHtml(it.title)
    const meta = [it.shop, formatPrice(it.price)].filter(Boolean).map(escapeHtml).join(' · ')
    return `<li>${name}${meta ? ` <span>${meta}</span>` : ''}</li>`
  }).join('')
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c])

/** The public page for a shared look. No scripts at all; the CSP that serves it forbids them too. */
export function sharePage({ origin, id, items }) {
  const image = `${origin}/s/${id}/image`
  const names = items.map((x) => x.title).join(' and ')
  const total = items.length > 1 ? totalPrice(items) : null
  const rows = pieceRows(items)
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(`A look: ${names}`)}</title>
<meta name="robots" content="noindex">
<meta property="og:title" content="${escapeHtml(`A look: ${names}`)}">
<meta property="og:description" content="AI-generated try-on. Real fit may differ.">
<meta property="og:image" content="${escapeHtml(image)}">
<meta name="twitter:card" content="summary_large_image">
<style>
:root{--paper:#faf9f7;--ink:#141414;--ink2:#6b6965;--ink3:#a3a09b;--line:rgba(20,20,20,.08);color:var(--ink);background:var(--paper);font:15px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
@media (prefers-color-scheme:dark){:root{--paper:#121211;--ink:#f2f1ee;--ink2:#9c9a95;--ink3:#64625e;--line:rgba(242,241,238,.09)}}
*{box-sizing:border-box;margin:0}body{background:var(--paper);min-height:100vh;display:grid;place-items:start center;padding:32px 16px}
main{width:100%;max-width:420px;display:grid;gap:16px}
img{display:block;width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:4px;background:var(--line)}
.ai{font-size:12px;color:var(--ink3)}ul{list-style:none;padding:0;display:grid;gap:4px;border-top:1px solid var(--line);padding-top:12px}
a{color:var(--ink);text-underline-offset:3px}li span{color:var(--ink3);font-size:13px}.total{font-weight:500;font-variant-numeric:tabular-nums}
footer{font-size:12px;color:var(--ink3);padding-top:8px}
</style></head>
<body><main>
<img src="${escapeHtml(image)}" alt="${escapeHtml(`AI-generated try-on of ${names}`)}">
<p class="ai">AI-generated try-on · real fit may differ</p>
<ul>${rows}</ul>
${total ? `<p class="total">Together ${escapeHtml(formatPrice(total))}</p>` : ''}
<footer>Made with Fitting Room, a browser extension for trying clothes on from any shop.</footer>
</main></body></html>`
}
