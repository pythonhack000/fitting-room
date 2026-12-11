// End-to-end run of the extension in Chromium against the local server in mock mode (no credits spent):
// photo and consent, the "Try on" button on a shop page, a single try-on, an outfit of two pieces from the
// rack, and a side-by-side compare. Fails on any page error.
// usage: npm run test:e2e   (screenshots go to tests/e2e/out/)
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { mkdirSync, cpSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = resolve(root, 'tests/e2e/out'), EXT = resolve(tmpdir(), `fr-ext-${Date.now()}`)
const PORT = 8787, SHOP = `http://127.0.0.1:${PORT}/shop/`
mkdirSync(OUT, { recursive: true })
// a copy of the extension that talks to the local server instead of the deployed one
cpSync(resolve(root, 'extension'), EXT, { recursive: true })
writeFileSync(resolve(EXT, 'config.js'), `export const CONFIG = { serverUrl: 'http://127.0.0.1:${PORT}', appToken: 'dev-token' }\n`)

const server = spawn(process.execPath, [resolve(root, 'tools/dev-server.mjs'), String(PORT)], { env: { ...process.env, CLOTHSY_API_KEY: '' }, stdio: 'pipe' })
await new Promise((ok, bad) => { server.stdout.once('data', ok); server.once('exit', () => bad(new Error('server did not start'))) })

const ctx = await chromium.launchPersistentContext(resolve(tmpdir(), `fr-e2e-${Date.now()}`), {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 860 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
})
const errors = []
const check = (cond, msg) => { if (!cond) throw new Error(msg) }
try {
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
  const extId = new URL(sw.url()).host
  const panel = await ctx.newPage(); panel.on('pageerror', (e) => errors.push(`panel: ${e.message}`))
  await panel.setViewportSize({ width: 400, height: 860 })
  await panel.goto(`chrome-extension://${extId}/panel.html`)
  await panel.waitForFunction(() => document.getElementById('mode').textContent === 'Preview mode', null, { timeout: 10000 })
  await panel.setInputFiles('#photoInput', resolve(root, 'tests/fixtures/mannequin.jpg'))
  await panel.waitForSelector('#photoImg:not([hidden])')
  await panel.check('#consent')
  await panel.fill('#mySize', 'M')

  const shop = await ctx.newPage(); shop.on('pageerror', (e) => errors.push(`shop: ${e.message}`))
  const pressTryOn = async (sel) => {
    const box = await shop.locator(sel).boundingBox()
    await shop.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await shop.waitForTimeout(200)
    // the button sits in a closed shadow root at the photo's top right corner
    await shop.mouse.move(box.x + box.width - 60, box.y + 28); await shop.mouse.click(box.x + box.width - 60, box.y + 28)
  }
  // the button opens the mirror and puts the piece on the rack; the photo try-on is pressed there
  const tryFromRack = async (sel, rackCount) => {
    await pressTryOn(sel)
    await panel.waitForFunction((n) => document.getElementById('rackCount').textContent === n, String(rackCount), { timeout: 10000 })
    for (let i = 0; i < 20 && !shop.frames().some((f) => f.url().includes('/mirror.html')); i++) await shop.waitForTimeout(250)
    check(shop.frames().some((f) => f.url().includes('/mirror.html')), 'the mirror should open on the shop page')
    await panel.click('#tabRack'); await panel.locator('.item .try').first().click()
  }
  await shop.goto(SHOP); await shop.waitForTimeout(800)
  await tryFromRack('#main', 1)
  await panel.waitForFunction(() => document.getElementById('looksCount').textContent === '1', null, { timeout: 20000 })
  const first = await panel.evaluate(() => ({ title: document.querySelector('.look .pieces a')?.textContent, ai: document.querySelector('.look .ai')?.textContent, rack: document.getElementById('rackCount').textContent, verdict: document.querySelector('.look .verdict')?.textContent }))
  check(first.verdict === 'Not in your size', `the look should warn that M is sold out, got ${first.verdict}`)
  check(first.title === 'Everyday cotton tee', `main photo should be named from Product data, got ${first.title}`)
  check(first.ai.startsWith('Preview'), 'mock looks must say they are previews')
  console.log('single try-on:', first)
  await panel.click('#tabRack')
  const fit = await panel.locator('.item', { hasText: 'Everyday cotton tee' }).locator('.fit')
  const fitText = await fit.textContent()
  check(fitText === 'M is sold out · S, L in stock · Size guide', `size line should warn that M is sold out, got ${fitText}`)
  check((await fit.locator('a').getAttribute('href')) === `${SHOP}sizes.html`, 'the size guide should link to the shop page')
  console.log('size:', fitText)
  check(await panel.locator('#looks .look .share').first().isHidden(), 'previews must not offer a share link')

  await tryFromRack('#jacket', 2); await panel.waitForFunction(() => document.getElementById('looksCount').textContent === '2', null, { timeout: 20000 })
  await tryFromRack('#trousers', 3); await panel.waitForFunction(() => document.getElementById('looksCount').textContent === '3', null, { timeout: 20000 })
  const logo = await shop.locator('.logo').boundingBox()
  await shop.mouse.move(logo.x + 20, logo.y + 20); await shop.waitForTimeout(200)
  check(await panel.evaluate(() => document.getElementById('rackCount').textContent) === '3', 'the logo must not be offered for try-on')

  // outfit: jacket over trousers, both from the rack
  await panel.click('#tabRack')
  const outfitBtn = (title) => panel.locator('.item', { hasText: title }).locator('.out')
  await outfitBtn('Grey straight trousers').click(); await outfitBtn('Red overshirt').click()
  check((await panel.textContent('#barTitle')) === 'Outfit of 2 pieces', 'outfit bar should count two pieces')
  await panel.click('#barGo')
  await panel.waitForFunction(() => document.getElementById('looksCount').textContent === '4', null, { timeout: 30000 })
  const outfit = await panel.evaluate(() => [...document.querySelectorAll('#looks .look')[0].querySelectorAll('.pieces a')].map((a) => a.textContent))
  check(outfit.join(',') === 'Grey straight trousers,Red overshirt', `outfit pieces in order, got ${outfit}`)
  console.log('outfit:', outfit)

  // compare two pieces side by side
  await panel.click('#tabRack')
  const cmpBtn = (title) => panel.locator('.item', { hasText: title }).locator('.cmp')
  await cmpBtn('Everyday cotton tee').click(); await cmpBtn('Red overshirt').click()
  await panel.click('#barGo')
  await panel.waitForSelector('#compare:not([hidden])', { timeout: 30000 })
  const side = await panel.locator('#compareGrid .look').count()
  check(side === 2, `compare should show two looks, got ${side}`)
  console.log('compare:', side, 'looks side by side')
  check(await panel.evaluate(() => document.getElementById('bar').offsetParent === null), 'the action bar must hide once the compare has run')
  await panel.screenshot({ path: resolve(OUT, 'panel-looks.png'), fullPage: true })
  await panel.click('#tabRack'); await panel.screenshot({ path: resolve(OUT, 'panel-rack.png'), fullPage: true })
  await pressTryOn('#main').catch(() => {}); await shop.screenshot({ path: resolve(OUT, 'shop.png') })
  check(!errors.length, `page errors: ${errors.join(' | ')}`)
  console.log('e2e passed')
} catch (e) {
  console.error('FAILED', e.message, errors)
  process.exitCode = 1
} finally {
  await ctx.close(); server.kill()
}
