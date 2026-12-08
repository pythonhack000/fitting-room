// End-to-end run of sharing a look, against the local server in live mode with a fake Clothsy (no credits):
// a real try-on, Share, the public page opened by a stranger without the extension, then Stop sharing;
// then two looks side by side, Ask friends, a stranger votes, the tally shows up, Close poll.
// usage: npm run test:e2e:share
import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { mkdirSync, cpSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const OUT = resolve(root, 'tests/e2e/out'), EXT = resolve(tmpdir(), `fr-ext-share-${Date.now()}`)
const PORT = 8788, SHOP = `http://127.0.0.1:${PORT}/shop/`
mkdirSync(OUT, { recursive: true })
cpSync(resolve(root, 'extension'), EXT, { recursive: true })
writeFileSync(resolve(EXT, 'config.js'), `export const CONFIG = { serverUrl: 'http://127.0.0.1:${PORT}', appToken: 'dev-token' }\n`)

const server = spawn(process.execPath, [resolve(root, 'tools/dev-server.mjs'), String(PORT)], { env: { ...process.env, CLOTHSY_API_KEY: '', FAKE_CLOTHSY: '1' }, stdio: 'pipe' })
await new Promise((ok, bad) => { server.stdout.once('data', ok); server.once('exit', () => bad(new Error('server did not start'))) })
const ctx = await chromium.launchPersistentContext(resolve(tmpdir(), `fr-share-${Date.now()}`), {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 860 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
})
const stranger = await chromium.launch({ channel: 'chromium', headless: true })
const errors = []
const check = (cond, msg) => { if (!cond) throw new Error(msg) }
try {
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
  const panel = await ctx.newPage(); panel.on('pageerror', (e) => errors.push(`panel: ${e.message}`))
  await panel.setViewportSize({ width: 400, height: 860 })
  await panel.goto(`chrome-extension://${new URL(sw.url()).host}/panel.html`)
  await panel.waitForFunction(() => document.getElementById('mode').textContent.startsWith('Live'), null, { timeout: 10000 })
  await panel.setInputFiles('#photoInput', resolve(root, 'tests/fixtures/mannequin.jpg'))
  await panel.waitForSelector('#photoImg:not([hidden])'); await panel.check('#consent')

  const shop = await ctx.newPage(); shop.on('pageerror', (e) => errors.push(`shop: ${e.message}`))
  await shop.goto(SHOP); await shop.waitForTimeout(800)
  const box = await shop.locator('#main').boundingBox()
  await shop.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await shop.waitForTimeout(200)
  await shop.mouse.click(box.x + box.width - 60, box.y + 28)
  await panel.waitForFunction(() => document.getElementById('looksCount').textContent === '1', null, { timeout: 20000 })
  check((await panel.textContent('.look .ai')).startsWith('AI-generated'), 'a live look is labelled AI-generated')

  await panel.click('.look .share')
  await panel.waitForSelector('.look .unshare:not([hidden])', { timeout: 10000 })
  const url = await panel.evaluate(async () => (await (await import('./src/store.js')).allLooks())[0].share.url)
  check(url.startsWith(`http://127.0.0.1:${PORT}/s/`), `share url, got ${url}`)
  check((await panel.textContent('.look .share')) === 'Copy link', 'a shared look offers to copy its link again')
  console.log('shared:', url.replace(/\/s\/.*/, '/s/<id>'), '|', await panel.textContent('#status'))

  // someone without the extension opens the link
  const page = await (await stranger.newContext()).newPage()
  page.on('pageerror', (e) => errors.push(`share page: ${e.message}`))
  const res = await page.goto(url)
  check(res.status() === 200, `share page status ${res.status()}`)
  check(await page.evaluate(() => document.querySelector('img').complete && document.querySelector('img').naturalWidth > 0), 'the shared image loads')
  const text = await page.textContent('main')
  check(text.includes('Everyday cotton tee') && text.includes('AI-generated'), 'the page names the piece and says it is AI-generated')
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: resolve(OUT, 'share-page.png'), fullPage: true })

  await panel.click('.look .unshare')
  await panel.waitForSelector('.look .unshare', { state: 'hidden', timeout: 10000 })
  check((await (await page.goto(url)).status()) === 404, 'the link stops working after Stop sharing')
  console.log('stopped sharing: link answers 404')

  // ask friends: two real looks side by side, one link, a stranger votes
  const box2 = await shop.locator('#jacket').boundingBox()
  await shop.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2); await shop.waitForTimeout(200)
  await shop.mouse.click(box2.x + box2.width - 60, box2.y + 28)
  await panel.waitForFunction(() => document.getElementById('looksCount').textContent === '2', null, { timeout: 20000 })
  await panel.click('#tabRack')
  for (const t of ['Everyday cotton tee', 'Red overshirt']) await panel.locator('.item', { hasText: t }).locator('.cmp').click()
  await panel.click('#barGo')
  await panel.waitForSelector('#compare:not([hidden])', { timeout: 30000 })
  await panel.click('#askFriends')
  await panel.waitForSelector('#poll:not([hidden])', { timeout: 10000 })
  const pollUrl = await panel.evaluate(async () => (await chrome.storage.local.get('poll')).poll.url)
  const voter = await (await stranger.newContext()).newPage()
  voter.on('pageerror', (e) => errors.push(`poll page: ${e.message}`))
  check((await voter.goto(pollUrl)).status() === 200, 'the poll opens without the extension')
  check(await voter.locator('figure img').evaluateAll((imgs) => imgs.length === 2 && imgs.every((i) => i.naturalWidth > 0)), 'both looks load on the poll')
  check(!(await voter.textContent('main')).includes('1 vote'), 'counts stay hidden until you pick')
  await voter.locator('figure').nth(1).locator('button').click()
  await voter.waitForSelector('.pick')
  check((await voter.locator('figure').nth(1).textContent()).includes('Your pick'), 'the page remembers the pick')
  check(await voter.locator('h1').count() === 1 && await voter.locator('figure').count() === 2, 'one heading and two looks on the poll page')
  await voter.setViewportSize({ width: 390, height: 844 }); await voter.screenshot({ path: resolve(OUT, 'poll-page.png'), fullPage: true })
  await panel.click('#tabRack'); await panel.click('#tabLooks')   // opening Looks refreshes the tally
  await panel.waitForFunction(() => document.querySelector('#pollVotes li.lead .n')?.textContent === '1 vote', null, { timeout: 10000 })
  console.log('poll:', (await panel.locator('#pollVotes').innerText()).replace(/\n/g, ' | '))
  check((await panel.textContent('#buyTitle')) === 'Friends picked B', 'the winner is named once friends voted')
  const [tab] = await Promise.all([ctx.waitForEvent('page'), panel.click('#buyGo')])
  await tab.waitForLoadState('domcontentloaded')
  check(tab.url() === SHOP, `Buy the winner opens the piece's shop page, got ${tab.url()}`)
  console.log('buy the winner:', await panel.textContent('#buySub'), '->', tab.url())
  await tab.close()
  await panel.screenshot({ path: resolve(OUT, 'panel-poll.png'), fullPage: true })
  await panel.click('#pollClose')
  await panel.waitForSelector('#poll', { state: 'hidden', timeout: 10000 })
  check((await (await voter.goto(pollUrl)).status()) === 404, 'a closed poll link answers 404')
  console.log('closed poll: link answers 404')
  check(!errors.length, `page errors: ${errors.join(' | ')}`)
  console.log('share e2e passed')
} catch (e) {
  console.error('FAILED', e.message, errors)
  process.exitCode = 1
} finally {
  await ctx.close(); await stranger.close(); server.kill()
}
