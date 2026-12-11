// The live mirror in Chromium with a recorded camera and a stand-in server: no credits spent.
// The stand-in "dresses" the picture by turning everything below the face blue, so the garment can be told apart from the camera.
// usage: node tests/e2e/mirror.mjs camera.mjpeg   (a recording of one person facing the camera)
import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const EXT = resolve(root, 'extension'), OUT = resolve(root, 'tests/e2e/out')
mkdirSync(OUT, { recursive: true })
const ctx = await chromium.launchPersistentContext(resolve(tmpdir(), `fr-mirror-${Date.now()}`), {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${resolve(process.argv[2])}`],
})
const problems = []
try {
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
  await sw.evaluate(() => chrome.storage.local.set({ consent: true, rack: [{ id: 'tee', title: 'Blue tee', imageUrl: chrome.runtime.getURL('icons/128.png'), shop: 'test', pageUrl: '' }] }))
  const page = await ctx.newPage()
  page.on('pageerror', (e) => problems.push(e.message))
  await page.addInitScript(() => {
    const real = window.fetch
    let person
    const answer = (data) => new Response(JSON.stringify({ success: true, data }), { headers: { 'Content-Type': 'application/json' } })
    window.fetch = async (url, init) => {
      const path = new URL(url, location.href).pathname
      if (path === '/image') { if (init.body.size > 20000) person = init.body; return answer({ key: 'a'.repeat(64), id: 'img_standin' }) }
      if (path === '/tryon') return answer({ key: 'b'.repeat(64), cached: false })
      if (!path.startsWith('/result/')) return real(url, init)
      const bmp = await createImageBitmap(person), c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d')
      g.drawImage(bmp, 0, 0); g.globalCompositeOperation = 'hue'; g.fillStyle = '#2060c0'; g.fillRect(0, c.height * 0.36, c.width, c.height)
      return new Response(await c.convertToBlob({ type: 'image/jpeg' }))
    }
  })
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/mirror.html`)
  await page.screenshot({ path: resolve(OUT, 'mirror-start.png') })
  await page.click('#open')
  await page.waitForSelector('#start', { state: 'hidden', timeout: 60000 })
  await page.locator('#rail button').click()
  await page.waitForFunction(() => document.querySelector('#rail [aria-pressed="true"]') || /could|without|Nobody|clear|failed/i.test(document.getElementById('status').textContent), null, { timeout: 60000 })
  console.log('status:', await page.textContent('#status'))
  for (let i = 0; i < 4; i++) { await page.waitForTimeout(900); await page.screenshot({ path: resolve(OUT, `mirror-${i}.png`) }) }
  const fps = await page.evaluate(() => new Promise((done) => { const v = document.getElementById('camera'); let n = 0; const t = performance.now(); const f = () => { n++; performance.now() - t > 3000 ? done(n / 3) : v.requestVideoFrameCallback(f) }; v.requestVideoFrameCallback(f) }))
  console.log('frames a second:', Math.round(fps))
} finally { await ctx.close() }
if (problems.length) { console.error(problems.join('\n')); process.exit(1) }
