// Fitting Room server (Cloudflare Worker). Holds the Clothsy key, caches every result, and guards the credits.
// Without CLOTHSY_API_KEY it runs in mock mode: uploads and try-ons succeed without calling Clothsy,
// so the extension can be built and tested without spending a single credit.
import { makeClothsy, ClothsyError } from './clothsy.js'
import { SHARE_ID_RE, newShareId, parseShare, sharePage } from './share.js'
import { parsePoll, pollPage, tally, castVote, voterFrom, VOTER_COOKIE } from './poll.js'
import { sha256Hex, resultKey, checkImage, parseTryon, validInstall, budgetVerdict, dayStamp, IMAGE_ID_TTL_S, RESULT_TTL_S } from './logic.js'

const DEFAULT_FLOOR = 10, DEFAULT_PER_INSTALL = 12
const IP_SHARE = 2   // one network may use two installs' worth a day (a household, an office)
const KEY_PATH = /^\/result\/([a-f0-9]{64})$/
const PUBLIC_SHARE = /^\/s\/([A-Za-z0-9_-]{22})(\/image)?$/
const SHARE_PATH = /^\/share\/([A-Za-z0-9_-]{22})$/
const DEFAULT_SHARES_PER_DAY = 20
const PUBLIC_POLL = /^\/p\/([A-Za-z0-9_-]{22})(?:\/(\d)\/image)?$/
const POLL_PATH = /^\/poll\/([A-Za-z0-9_-]{22})$/
const DEFAULT_VOTES_PER_NETWORK = 25   // a group chat behind one office or home connection still fits
const VOTER_MAX_AGE_S = 365 * 86400

const cors = (req) => ({
  'Access-Control-Allow-Origin': req.headers.get('Origin') || '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-App-Token, X-Install-Id',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
})
const json = (req, status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...cors(req) } })
const fail = (req, status, code, error) => json(req, status, { success: false, code, error })
const ok = (req, data) => json(req, 200, { success: true, data })

export default {
  async fetch(req, env, ctx, deps = {}) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) })
    const url = new URL(req.url)
    // shared look pages are public: the unguessable id in the link is the permission
    const pub = req.method === 'GET' && url.pathname.match(PUBLIC_SHARE)
    if (pub) return openShare(env, url.origin, pub[1], Boolean(pub[2]))
    const poll = url.pathname.match(PUBLIC_POLL)
    if (poll && req.method === 'GET') return poll[2] === undefined ? openPoll(req, env, url, poll[1]) : pollImage(env, poll[1], Number(poll[2]))
    if (poll && req.method === 'POST' && poll[2] === undefined) return vote(req, env, url, poll[1])
    if (env.APP_TOKEN && req.headers.get('X-App-Token') !== env.APP_TOKEN) return fail(req, 401, 'UNAUTHORIZED', 'Unknown client.')
    const live = Boolean(env.CLOTHSY_API_KEY)
    const clothsy = live ? makeClothsy(env.CLOTHSY_API_KEY, deps) : null
    try {
      if (req.method === 'GET' && url.pathname === '/health') return ok(req, { mode: live ? 'live' : 'mock', credits: live ? await clothsy.credits() : null })
      if (req.method === 'POST' && url.pathname === '/image') return await uploadImage(req, env, clothsy)
      if (req.method === 'POST' && url.pathname === '/tryon') return await tryon(req, env, clothsy, deps.now ?? Date.now, deps.fetchImpl ?? fetch)
      const m = req.method === 'GET' && url.pathname.match(KEY_PATH)
      if (m) return await result(req, env, m[1])
      if (req.method === 'POST' && url.pathname === '/share') return await createShare(req, env, url.origin, deps.now ?? Date.now)
      const d = req.method === 'DELETE' && url.pathname.match(SHARE_PATH)
      if (d) return await deleteShare(req, env, d[1])
      if (req.method === 'POST' && url.pathname === '/poll') return await createPoll(req, env, url.origin, deps.now ?? Date.now)
      const pm = url.pathname.match(POLL_PATH)
      if (pm && (req.method === 'GET' || req.method === 'DELETE')) return await ownPoll(req, env, pm[1])
      return fail(req, 404, 'NOT_FOUND', 'No such endpoint.')
    } catch (e) {
      if (e instanceof ClothsyError) return fail(req, e.status >= 400 && e.status < 600 ? e.status : 502, e.code, e.message)
      return fail(req, 500, 'INTERNAL_ERROR', 'Something went wrong. Try again in a moment.')
    }
  },
}

// Uploads cost nothing at Clothsy, but the same photo is still uploaded only once a day.
async function uploadImage(req, env, clothsy) {
  const bytes = new Uint8Array(await req.arrayBuffer())
  const check = checkImage(req.headers.get('Content-Type'), bytes.byteLength)
  if (!check.ok) return fail(req, 400, check.code, check.error)
  const key = await sha256Hex(bytes)
  if (!clothsy) return ok(req, { key, id: `mock_${key}` })
  const cached = await env.CACHE.get(`img:${key}`)
  if (cached) return ok(req, { key, id: cached })
  const id = await clothsy.upload(bytes, check.type)
  await env.CACHE.put(`img:${key}`, id, { expirationTtl: IMAGE_ID_TTL_S })
  return ok(req, { key, id })
}

async function tryon(req, env, clothsy, now, fetchImpl) {
  let body
  try { body = await req.json() } catch { return fail(req, 400, 'BAD_JSON', 'Send a JSON body.') }
  const parsed = parseTryon(body)
  if (!parsed.ok) return fail(req, 400, parsed.code || 'BAD_REQUEST', parsed.error)
  const t = parsed.value
  const key = await resultKey(t.personKey, t.garmentKey)
  if (await env.CACHE.get(`res:${key}`, 'arrayBuffer')) return ok(req, { key, cached: true })
  if (!clothsy) return ok(req, { key, cached: false, mock: true })

  const install = req.headers.get('X-Install-Id')
  if (!validInstall(install)) return fail(req, 400, 'NO_INSTALL', 'Missing install id.')
  // install ids are made by the client, so the network address is counted too
  const day = dayStamp(now()), ip = req.headers.get('CF-Connecting-IP') || 'local'
  const counter = `use:${install}:${day}`, ipCounter = `ip:${ip}:${day}`
  const [usedToday, ipToday] = await Promise.all([counter, ipCounter].map(async (k) => Number(await env.CACHE.get(k)) || 0))
  const perInstall = Number(env.PER_INSTALL_DAILY ?? DEFAULT_PER_INSTALL)
  const verdict = budgetVerdict({ credits: await clothsy.credits(), floor: Number(env.CREDIT_FLOOR ?? DEFAULT_FLOOR), usedToday: Math.max(usedToday, ipToday / IP_SHARE), perInstallDaily: perInstall })
  if (!verdict.ok) return fail(req, 429, verdict.code, verdict.error)

  const resultUrl = await clothsy.run({ personImageId: t.personImageId, garmentImageId: t.garmentImageId, title: t.title, idempotencyKey: key })
  const img = await fetchImpl(resultUrl)
  if (!img.ok) throw new ClothsyError(502, 'RESULT_DOWNLOAD_FAILED', 'The finished try-on could not be downloaded.')
  // the bytes are stored exactly as served, so the AI label in the file's metadata survives
  await env.CACHE.put(`res:${key}`, await img.arrayBuffer(), { expirationTtl: RESULT_TTL_S, metadata: { type: img.headers.get('Content-Type') || 'image/jpeg', title: t.title } })
  await Promise.all([env.CACHE.put(counter, String(usedToday + 1), { expirationTtl: 2 * 86400 }), env.CACHE.put(ipCounter, String(ipToday + 1), { expirationTtl: 2 * 86400 })])
  return ok(req, { key, cached: false })
}

async function result(req, env, key) {
  const { value, metadata } = await env.CACHE.getWithMetadata(`res:${key}`, 'arrayBuffer')
  if (!value) return fail(req, 404, 'NOT_FOUND', 'No saved try-on with that key.')
  return new Response(value, { headers: { 'Content-Type': metadata?.type || 'image/jpeg', 'Cache-Control': 'private, max-age=86400', ...cors(req) } })
}

// ---------- shared looks ----------
async function createShare(req, env, origin, now) {
  let body
  try { body = await req.json() } catch { return fail(req, 400, 'BAD_JSON', 'Send a JSON body.') }
  const parsed = parseShare(body)
  if (!parsed.ok) return fail(req, 400, 'BAD_REQUEST', parsed.error)
  const install = req.headers.get('X-Install-Id')
  if (!validInstall(install)) return fail(req, 400, 'NO_INSTALL', 'Missing install id.')
  if (!(await env.CACHE.get(`res:${parsed.value.key}`, 'arrayBuffer'))) return fail(req, 409, 'NOT_SHAREABLE', 'Only real try-ons can be shared. Previews stay on this computer.')
  const counter = `shr:${install}:${dayStamp(now())}`, used = Number(await env.CACHE.get(counter)) || 0
  if (used >= Number(env.SHARES_PER_DAY ?? DEFAULT_SHARES_PER_DAY)) return fail(req, 429, 'SHARE_LIMIT', 'That is enough shared looks for today.')
  const id = newShareId()
  await env.CACHE.put(`share:${id}`, JSON.stringify({ ...parsed.value, owner: install, at: now() }), { expirationTtl: RESULT_TTL_S })
  await env.CACHE.put(counter, String(used + 1), { expirationTtl: 2 * 86400 })
  return ok(req, { id, url: `${origin}/s/${id}` })
}

async function deleteShare(req, env, id) {
  const raw = await env.CACHE.get(`share:${id}`)
  if (!raw) return ok(req, { id, deleted: true })   // already gone: nothing left to stop
  if (JSON.parse(raw).owner !== req.headers.get('X-Install-Id')) return fail(req, 403, 'NOT_YOURS', 'Only the person who shared this look can stop sharing it.')
  await env.CACHE.delete(`share:${id}`)
  return ok(req, { id, deleted: true })
}

const PAGE_HEADERS = {
  'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',   // stop sharing has to take effect at once, even in browsers that opened the link
}
const gone = () => new Response('This look is no longer shared.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...PAGE_HEADERS } })

async function openShare(env, origin, id, wantsImage) {
  if (!SHARE_ID_RE.test(id)) return gone()
  const raw = await env.CACHE.get(`share:${id}`)
  if (!raw) return gone()
  const look = JSON.parse(raw)
  const { value, metadata } = await env.CACHE.getWithMetadata(`res:${look.key}`, 'arrayBuffer')
  if (!value) return gone()
  if (wantsImage) return new Response(value, { headers: { ...PAGE_HEADERS, 'Content-Type': metadata?.type || 'image/jpeg' } })
  return new Response(sharePage({ origin, id, items: look.items }), { headers: { ...PAGE_HEADERS, 'Content-Type': 'text/html; charset=utf-8' } })
}

// ---------- polls ----------
const POLL_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
const readPoll = async (env, id) => { const raw = await env.CACHE.get(`poll:${id}`); return raw ? JSON.parse(raw) : null }
const savePoll = (env, id, poll) => env.CACHE.put(`poll:${id}`, JSON.stringify(poll), { expirationTtl: RESULT_TTL_S })

async function createPoll(req, env, origin, now) {
  let body
  try { body = await req.json() } catch { return fail(req, 400, 'BAD_JSON', 'Send a JSON body.') }
  const parsed = parsePoll(body)
  if (!parsed.ok) return fail(req, 400, 'BAD_REQUEST', parsed.error)
  const install = req.headers.get('X-Install-Id')
  if (!validInstall(install)) return fail(req, 400, 'NO_INSTALL', 'Missing install id.')
  const stored = await Promise.all(parsed.value.map((o) => env.CACHE.get(`res:${o.key}`, 'arrayBuffer')))
  if (stored.some((v) => !v)) return fail(req, 409, 'NOT_SHAREABLE', 'Only real try-ons can go in a poll. Previews stay on this computer.')
  const counter = `shr:${install}:${dayStamp(now())}`, used = Number(await env.CACHE.get(counter)) || 0
  if (used >= Number(env.SHARES_PER_DAY ?? DEFAULT_SHARES_PER_DAY)) return fail(req, 429, 'SHARE_LIMIT', 'That is enough shared looks for today.')
  const id = newShareId()
  await savePoll(env, id, { options: parsed.value, owner: install, at: now(), votes: {}, networks: {} })
  await env.CACHE.put(counter, String(used + 1), { expirationTtl: 2 * 86400 })
  return ok(req, { id, url: `${origin}/p/${id}` })
}

// the owner reads the tally from the extension, or closes the poll
async function ownPoll(req, env, id) {
  const poll = await readPoll(env, id)
  if (!poll) return fail(req, 404, 'NOT_FOUND', 'That poll is closed.')
  if (poll.owner !== req.headers.get('X-Install-Id')) return fail(req, 403, 'NOT_YOURS', 'Only the person who asked can see or close this poll.')
  if (req.method === 'DELETE') { await env.CACHE.delete(`poll:${id}`); return ok(req, { id, deleted: true }) }
  return ok(req, { id, votes: tally(poll), voters: Object.keys(poll.votes).length })
}

const voterCookie = (url, voter) => `${VOTER_COOKIE}=${voter}; Path=/p/; Max-Age=${VOTER_MAX_AGE_S}; HttpOnly; SameSite=Lax${url.protocol === 'https:' ? '; Secure' : ''}`

async function openPoll(req, env, url, id) {
  const poll = await readPoll(env, id)
  if (!poll) return gone()
  const known = voterFrom(req.headers.get('Cookie')), voter = known || newShareId()
  const headers = { ...PAGE_HEADERS, 'Content-Security-Policy': POLL_CSP, 'Content-Type': 'text/html; charset=utf-8', ...(known ? {} : { 'Set-Cookie': voterCookie(url, voter) }) }
  return new Response(pollPage({ origin: url.origin, id, poll, voter: known }), { headers })
}

async function pollImage(env, id, i) {
  const poll = await readPoll(env, id)
  const option = poll?.options[i]
  if (!option) return gone()
  const { value, metadata } = await env.CACHE.getWithMetadata(`res:${option.key}`, 'arrayBuffer')
  if (!value) return gone()
  return new Response(value, { headers: { ...PAGE_HEADERS, 'Content-Type': metadata?.type || 'image/jpeg' } })
}

async function vote(req, env, url, id) {
  const poll = await readPoll(env, id)
  if (!poll) return gone()
  const raw = String((await req.formData().catch(() => null))?.get('choice') ?? '')
  const choice = /^\d$/.test(raw) ? Number(raw) : NaN
  const voter = voterFrom(req.headers.get('Cookie')) || newShareId()
  const network = (await sha256Hex(req.headers.get('CF-Connecting-IP') || 'local')).slice(0, 16)   // never the raw address
  const result = castVote(poll, { voter, choice, network, perNetwork: Number(env.VOTES_PER_NETWORK ?? DEFAULT_VOTES_PER_NETWORK) })
  if (!result.ok) return new Response(result.error, { status: result.status, headers: { ...PAGE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } })
  await savePoll(env, id, result.poll)
  return new Response(null, { status: 303, headers: { ...PAGE_HEADERS, Location: `/p/${id}`, 'Set-Cookie': voterCookie(url, voter) } })
}
