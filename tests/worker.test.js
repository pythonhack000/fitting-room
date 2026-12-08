import { test } from 'node:test'
import assert from 'node:assert/strict'
import worker from '../worker/src/index.js'
import { sha256Hex, resultKey, checkImage, parseTryon, budgetVerdict } from '../worker/src/logic.js'

// in-memory stand-in for a Workers KV namespace
function fakeKV() {
  const store = new Map()
  return {
    store,
    async get(k, type) { const e = store.get(k); if (!e) return null; return type === 'arrayBuffer' ? e.value : e.value },
    async getWithMetadata(k) { const e = store.get(k); return e ? { value: e.value, metadata: e.metadata } : { value: null, metadata: null } },
    async put(k, value, opts = {}) { store.set(k, { value, metadata: opts.metadata }) },
    async delete(k) { store.delete(k) },
  }
}

// fake Clothsy: counts calls, finishes a try-on on the second poll
function fakeClothsy({ credits = 100, failStatus } = {}) {
  const calls = { upload: 0, start: 0, poll: 0, result: 0, keys: [] }
  const fetchImpl = async (url, init = {}) => {
    const path = String(url).replace('https://api.clothsyai.fabricvton.com/api/v1', '')
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (path === '/account') return reply(200, { credits, scope: 'key' })
    if (path === '/images') { calls.upload++; return reply(201, { id: `img_upload${calls.upload}abcdef` }) }
    if (path === '/tryons') { calls.start++; calls.keys.push(init.headers['Idempotency-Key']); return reply(202, { id: 'tryon-1', status: 'pending' }) }
    if (path.startsWith('/tryons/')) { calls.poll++; return failStatus ? reply(200, { status: 'failed', message: 'nope' }) : reply(200, calls.poll < 2 ? { status: 'pending' } : { status: 'success', resultUrl: 'https://cdn.example/result.jpg' }) }
    if (String(url) === 'https://cdn.example/result.jpg') { calls.result++; return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/jpeg' } }) }
    return reply(404, { code: 'NOT_FOUND' })
  }
  return { calls, deps: { fetchImpl, sleep: async () => {}, now: () => 1_800_000_000_000 } }
}

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7])
const env = (extra = {}) => ({ CACHE: fakeKV(), APP_TOKEN: 'tok', ...extra })
const call = (e, deps, method, path, { body, type, token = 'tok', install = 'install-0001' } = {}) =>
  worker.fetch(new Request(`https://fr.example${path}`, { method, body, headers: { 'X-App-Token': token, 'X-Install-Id': install, ...(type ? { 'Content-Type': type } : {}) } }), e, {}, deps)

async function tryonBody(e, deps) {
  const person = await (await call(e, deps, 'POST', '/image', { body: JPEG, type: 'image/jpeg' })).json()
  const garment = await (await call(e, deps, 'POST', '/image', { body: new Uint8Array([0xff, 0xd8, 9]), type: 'image/jpeg' })).json()
  return JSON.stringify({ personImageId: person.data.id, garmentImageId: garment.data.id, personKey: person.data.key, garmentKey: garment.data.key, title: 'Denim jacket', consent: true })
}

test('result key is stable and order-sensitive', async () => {
  const a = await sha256Hex('a'), b = await sha256Hex('b')
  assert.equal(await resultKey(a, b), await resultKey(a, b))
  assert.notEqual(await resultKey(a, b), await resultKey(b, a))
})

test('checkImage accepts JPEG and PNG up to 4 MB only', () => {
  assert.equal(checkImage('image/jpeg', 10).ok, true)
  assert.equal(checkImage('image/png; charset=binary', 10).ok, true)
  assert.equal(checkImage('image/webp', 10).code, 'UNSUPPORTED_IMAGE')
  assert.equal(checkImage('image/jpeg', 4 * 1024 * 1024 + 1).code, 'IMAGE_TOO_LARGE')
  assert.equal(checkImage('image/jpeg', 0).code, 'EMPTY_IMAGE')
})

test('parseTryon requires consent, image ids and hex keys, and trims the title', async () => {
  const k = await sha256Hex('x')
  const good = { personImageId: 'img_abcdefgh', garmentImageId: `mock_${k}`, personKey: k, garmentKey: k, title: `  a   ${'b'.repeat(200)}`, consent: true }
  assert.equal(parseTryon({ ...good, consent: false }).code, 'CONSENT_REQUIRED')
  assert.equal(parseTryon({ ...good, personKey: 'zz' }).ok, false)
  assert.equal(parseTryon({ ...good, garmentImageId: 'https://evil' }).ok, false)
  assert.equal(parseTryon(good).value.title.length, 120)
})

test('budget keeps the demo reserve and a daily share per install', () => {
  assert.equal(budgetVerdict({ credits: 10, floor: 10, usedToday: 0, perInstallDaily: 12 }).code, 'BUDGET_RESERVED')
  assert.equal(budgetVerdict({ credits: 50, floor: 10, usedToday: 12, perInstallDaily: 12 }).code, 'DAILY_LIMIT')
  assert.equal(budgetVerdict({ credits: 50, floor: 10, usedToday: 3, perInstallDaily: 12 }).ok, true)
})

test('rejects calls without the app token', async () => {
  const res = await call(env(), {}, 'GET', '/health', { token: 'wrong' })
  assert.equal(res.status, 401)
})

test('mock mode uploads and tries on without any Clothsy call', async () => {
  const e = env(); let called = 0
  const deps = { fetchImpl: async () => { called++; throw new Error('no network in mock mode') } }
  assert.equal((await (await call(e, deps, 'GET', '/health')).json()).data.mode, 'mock')
  const res = await (await call(e, deps, 'POST', '/tryon', { body: await tryonBody(e, deps), type: 'application/json' })).json()
  assert.equal(res.data.mock, true)
  assert.equal(called, 0)
})

test('a live try-on is charged once: the repeat comes from the cache', async () => {
  const e = env({ CLOTHSY_API_KEY: 'k' }); const { calls, deps } = fakeClothsy()
  const body = await tryonBody(e, deps)
  const first = await (await call(e, deps, 'POST', '/tryon', { body, type: 'application/json' })).json()
  const again = await (await call(e, deps, 'POST', '/tryon', { body, type: 'application/json' })).json()
  assert.equal(first.data.cached, false); assert.equal(again.data.cached, true)
  assert.equal(calls.start, 1)
  assert.equal(calls.keys[0], first.data.key)   // the result key is the Idempotency-Key
  const img = await call(e, deps, 'GET', `/result/${first.data.key}`)
  assert.equal(img.headers.get('Content-Type'), 'image/jpeg')
  assert.deepEqual([...new Uint8Array(await img.arrayBuffer())], [1, 2, 3])
})

test('the same photo is uploaded to Clothsy once', async () => {
  const e = env({ CLOTHSY_API_KEY: 'k' }); const { calls, deps } = fakeClothsy()
  await call(e, deps, 'POST', '/image', { body: JPEG, type: 'image/jpeg' })
  await call(e, deps, 'POST', '/image', { body: JPEG, type: 'image/jpeg' })
  assert.equal(calls.upload, 1)
})

test('live try-ons stop at the credit reserve', async () => {
  const e = env({ CLOTHSY_API_KEY: 'k', CREDIT_FLOOR: '10' }); const { calls, deps } = fakeClothsy({ credits: 10 })
  const res = await call(e, deps, 'POST', '/tryon', { body: await tryonBody(e, deps), type: 'application/json' })
  assert.equal(res.status, 429); assert.equal((await res.json()).code, 'BUDGET_RESERVED')
  assert.equal(calls.start, 0)
})

test('a failed try-on reports the reason and stores nothing', async () => {
  const e = env({ CLOTHSY_API_KEY: 'k' }); const { deps } = fakeClothsy({ failStatus: true })
  const res = await call(e, deps, 'POST', '/tryon', { body: await tryonBody(e, deps), type: 'application/json' })
  assert.equal(res.status, 422); assert.equal((await res.json()).code, 'TRYON_FAILED')
  assert.equal([...e.CACHE.store.keys()].some((k) => k.startsWith('res:')), false)
})

test('webp uploads are refused before reaching Clothsy', async () => {
  const e = env({ CLOTHSY_API_KEY: 'k' }); const { calls, deps } = fakeClothsy()
  const res = await call(e, deps, 'POST', '/image', { body: JPEG, type: 'image/webp' })
  assert.equal(res.status, 400); assert.equal(calls.upload, 0)
})

test('a fresh install id does not reset the limit for the same network', async () => {
  const e = env({ CLOTHSY_API_KEY: 'k', PER_INSTALL_DAILY: '1' }); const { calls, deps } = fakeClothsy()
  const req = (install, garment) => worker.fetch(new Request('https://fr.example/tryon', { method: 'POST', headers: { 'X-App-Token': 'tok', 'X-Install-Id': install, 'CF-Connecting-IP': '203.0.113.9', 'Content-Type': 'application/json' }, body: garment }), e, {}, deps)
  const bodies = []
  for (let i = 0; i < 4; i++) {
    const p = await (await call(e, deps, 'POST', '/image', { body: JPEG, type: 'image/jpeg' })).json()
    const g = await (await call(e, deps, 'POST', '/image', { body: new Uint8Array([0xff, 0xd8, i]), type: 'image/jpeg' })).json()
    bodies.push(JSON.stringify({ personImageId: p.data.id, garmentImageId: g.data.id, personKey: p.data.key, garmentKey: g.data.key, consent: true }))
  }
  const codes = []
  for (let i = 0; i < 4; i++) codes.push((await req(`install-000${i}`, bodies[i])).status)
  assert.deepEqual(codes, [200, 200, 429, 429])   // two installs' worth per network, then refused
  assert.equal(calls.start, 2)
})

// ---------- shared looks ----------
const pieces = [{ title: 'Red <script>alert(1)</script> overshirt', shop: 'field.shop', price: { amount: 49, currency: 'EUR' }, pageUrl: 'https://field.shop/p/1' },
  { title: 'Grey trousers', shop: 'other.shop', price: { amount: 30, currency: 'EUR' }, pageUrl: 'javascript:alert(1)' }]

async function liveLook() {
  const e = env({ CLOTHSY_API_KEY: 'k' }); const { deps } = fakeClothsy()
  const t = await (await call(e, deps, 'POST', '/tryon', { body: await tryonBody(e, deps), type: 'application/json' })).json()
  return { e, deps, key: t.data.key }
}
const share = (e, deps, key, install = 'install-0001', items = pieces) => call(e, deps, 'POST', '/share', { body: JSON.stringify({ key, items }), type: 'application/json', install })
const open = (e, path) => worker.fetch(new Request(`https://fr.example${path}`), e, {}, {})   // no app token: anyone with the link

test('a real try-on can be shared and opened by anyone with the link', async () => {
  const { e, deps, key } = await liveLook()
  const res = await (await share(e, deps, key)).json()
  assert.equal(res.success, true); assert.match(res.data.id, /^[A-Za-z0-9_-]{22}$/)
  assert.equal(res.data.url, `https://fr.example/s/${res.data.id}`)
  const page = await open(e, `/s/${res.data.id}`)
  assert.equal(page.status, 200); assert.match(page.headers.get('Content-Type'), /text\/html/)
  assert.match(page.headers.get('Content-Security-Policy'), /default-src 'none'/)
  assert.equal(page.headers.get('X-Robots-Tag'), 'noindex')
  assert.equal(page.headers.get('Cache-Control'), 'no-store')
  const html = await page.text()
  assert.ok(html.includes('Red &lt;script&gt;alert(1)&lt;/script&gt; overshirt')); assert.ok(!html.includes('<script>alert'))
  assert.ok(html.includes('href="https://field.shop/p/1"')); assert.ok(!html.includes('javascript:'))
  assert.ok(html.includes('AI-generated')); assert.ok(html.includes('79 EUR'))
  assert.ok(html.includes(`og:image" content="https://fr.example/s/${res.data.id}/image"`))
  const img = await open(e, `/s/${res.data.id}/image`)
  assert.equal(img.headers.get('Content-Type'), 'image/jpeg'); assert.deepEqual([...new Uint8Array(await img.arrayBuffer())], [1, 2, 3])
})

test('previews and unknown results cannot be shared', async () => {
  const e = env(); const res = await share(e, {}, 'a'.repeat(64))
  assert.equal(res.status, 409); assert.equal((await res.json()).code, 'NOT_SHAREABLE')
  const bad = await share(e, {}, 'nothex')
  assert.equal(bad.status, 400)
})

test('only the install that shared a look can stop sharing it', async () => {
  const { e, deps, key } = await liveLook()
  const { data } = await (await share(e, deps, key)).json()
  const stranger = await call(e, deps, 'DELETE', `/share/${data.id}`, { install: 'install-9999' })
  assert.equal(stranger.status, 403)
  const owner = await call(e, deps, 'DELETE', `/share/${data.id}`)
  assert.equal(owner.status, 200)
  assert.equal((await open(e, `/s/${data.id}`)).status, 404)
  assert.equal((await open(e, `/s/${data.id}/image`)).status, 404)
})

test('shares are capped per install per day', async () => {
  const { e, deps, key } = await liveLook()
  e.SHARES_PER_DAY = '2'
  const codes = []
  for (let i = 0; i < 3; i++) codes.push((await share(e, deps, key)).status)
  assert.deepEqual(codes, [200, 200, 429])
})

test('unknown share links answer 404 without the app token', async () => {
  const e = env()
  assert.equal((await open(e, '/s/AAAAAAAAAAAAAAAAAAAAAA')).status, 404)
  assert.equal((await open(e, '/health')).status, 401)
})

// ---------- polls: friends pick between looks ----------
async function liveKeys(n) {
  const e = env({ CLOTHSY_API_KEY: 'k' }); const { deps } = fakeClothsy()
  const keys = []
  for (let i = 0; i < n; i++) {
    const p = await (await call(e, deps, 'POST', '/image', { body: JPEG, type: 'image/jpeg' })).json()
    const g = await (await call(e, deps, 'POST', '/image', { body: new Uint8Array([0xff, 0xd8, 50 + i]), type: 'image/jpeg' })).json()
    const t = await (await call(e, deps, 'POST', '/tryon', { body: JSON.stringify({ personImageId: p.data.id, garmentImageId: g.data.id, personKey: p.data.key, garmentKey: g.data.key, consent: true }), type: 'application/json', install: `install-000${i}` })).json()
    keys.push(t.data.key)
  }
  return { e, deps, keys }
}
const makePoll = (e, deps, keys, install = 'install-0001') => call(e, deps, 'POST', '/poll', { install, type: 'application/json',
  body: JSON.stringify({ options: keys.map((key, i) => ({ key, items: [{ title: i ? 'Grey <b>coat</b>' : 'Red coat', shop: 's.com', price: null, pageUrl: 'https://s.com/p' }] })) }) })
const visit = (e, path, { method = 'GET', cookie, form } = {}) => worker.fetch(new Request(`https://fr.example${path}`, {
  method, redirect: 'manual',
  headers: { ...(cookie ? { Cookie: cookie } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), 'CF-Connecting-IP': '198.51.100.7' },
  body: form,
}), e, {}, {})

test('a poll of real looks opens for anyone, takes one vote per browser and lets them change it', async () => {
  const { e, deps, keys } = await liveKeys(2)
  const { data } = await (await makePoll(e, deps, keys)).json()
  assert.match(data.url, /\/p\/[A-Za-z0-9_-]{22}$/)
  const page = await visit(e, `/p/${data.id}`)
  assert.equal(page.status, 200); assert.match(page.headers.get('Content-Security-Policy'), /form-action 'self'/)
  const cookie = page.headers.get('Set-Cookie').split(';')[0]
  assert.match(cookie, /^fr_voter=[A-Za-z0-9_-]{22}$/)
  const html = await page.text()
  assert.ok(html.includes('Grey &lt;b&gt;coat&lt;/b&gt;')); assert.ok(!html.includes('<script'))
  assert.ok(html.includes(`/p/${data.id}/1/image`))

  const vote = await visit(e, `/p/${data.id}`, { method: 'POST', cookie, form: 'choice=1' })
  assert.equal(vote.status, 303); assert.equal(vote.headers.get('Location'), `/p/${data.id}`)
  await visit(e, `/p/${data.id}`, { method: 'POST', cookie, form: 'choice=0' })    // changed their mind
  await visit(e, `/p/${data.id}`, { method: 'POST', cookie: 'fr_voter=BBBBBBBBBBBBBBBBBBBBBB', form: 'choice=0' })
  const tally = await (await call(e, deps, 'GET', `/poll/${data.id}`)).json()
  assert.deepEqual(tally.data.votes, [2, 0])
  const after = await (await visit(e, `/p/${data.id}`, { cookie })).text()
  assert.ok(after.includes('2 votes')); assert.ok(after.includes('Your pick'))
  const img = await visit(e, `/p/${data.id}/1/image`)
  assert.equal(img.headers.get('Content-Type'), 'image/jpeg')
})

test('polls need two to four real looks and a valid choice', async () => {
  const { e, deps, keys } = await liveKeys(2)
  assert.equal((await makePoll(e, deps, keys.slice(0, 1))).status, 400)
  const preview = await makePoll(e, deps, [keys[0], 'c'.repeat(64)])
  assert.equal(preview.status, 409); assert.equal((await preview.json()).code, 'NOT_SHAREABLE')
  const { data } = await (await makePoll(e, deps, keys)).json()
  assert.equal((await visit(e, `/p/${data.id}`, { method: 'POST', cookie: 'fr_voter=AAAAAAAAAAAAAAAAAAAAAA', form: 'choice=7' })).status, 400)
  assert.equal((await visit(e, `/p/${data.id}/5/image`)).status, 404)
})

test('only the owner reads the tally or closes the poll, and a closed poll is gone', async () => {
  const { e, deps, keys } = await liveKeys(2)
  const { data } = await (await makePoll(e, deps, keys)).json()
  assert.equal((await call(e, deps, 'GET', `/poll/${data.id}`, { install: 'install-9999' })).status, 403)
  assert.equal((await call(e, deps, 'DELETE', `/poll/${data.id}`, { install: 'install-9999' })).status, 403)
  assert.equal((await call(e, deps, 'DELETE', `/poll/${data.id}`)).status, 200)
  assert.equal((await visit(e, `/p/${data.id}`)).status, 404)
  assert.equal((await call(e, deps, 'GET', `/poll/${data.id}`)).status, 404)
})

test('one network can only cast so many votes in a poll', async () => {
  const { e, deps, keys } = await liveKeys(2)
  e.VOTES_PER_NETWORK = '2'
  const { data } = await (await makePoll(e, deps, keys)).json()
  const codes = []
  for (let i = 0; i < 3; i++) codes.push((await visit(e, `/p/${data.id}`, { method: 'POST', cookie: `fr_voter=${String(i).repeat(22)}`, form: 'choice=0' })).status)
  assert.deepEqual(codes, [303, 303, 429])
})
