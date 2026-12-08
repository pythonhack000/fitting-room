// A stand-in for the Clothsy API for local runs (FAKE_CLOTHSY=1 npm run dev): every try-on "succeeds" and
// returns the person photo unchanged, so live-only features such as sharing can be tested without credits.
const API = 'https://api.clothsyai.fabricvton.com/api/v1'
const RESULT = 'https://fake-clothsy.local/result/'

export function fakeClothsy() {
  const uploads = new Map(), tryons = new Map()
  let n = 0
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  return async function fetchImpl(url, init = {}) {
    const u = String(url)
    if (u.startsWith(RESULT)) { const t = tryons.get(u.slice(RESULT.length)); return new Response(t.bytes, { headers: { 'Content-Type': t.type } }) }
    const path = u.replace(API, '')
    if (path === '/account') return reply(200, { credits: 100 })
    if (path === '/images') {
      const file = init.body.get('file'), id = `img_fake${String(++n).padStart(8, '0')}`
      uploads.set(id, { bytes: await file.arrayBuffer(), type: file.type || 'image/jpeg' })
      return reply(201, { id })
    }
    if (path === '/tryons') {
      const body = JSON.parse(init.body), id = `tryon${++n}`
      tryons.set(id, uploads.get(body.personImageId))
      return reply(202, { id, status: 'pending' })
    }
    const m = path.match(/^\/tryons\/(.+)$/)
    if (m) return reply(200, { status: 'success', resultUrl: RESULT + m[1] })
    return reply(404, { code: 'NOT_FOUND' })
  }
}
