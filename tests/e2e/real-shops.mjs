// Manual check against live shops (not part of CI: shops change and some block headless browsers).
// Opens product pages with the extension loaded, presses "Try on" on the biggest product photo and prints
// what reached the rack: title, price, shop, image. No try-on is made.
// usage: node tests/e2e/real-shops.mjs [productUrl ...]
import { chromium } from 'playwright'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { mkdirSync } from 'node:fs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const EXT = resolve(root, 'extension'), OUT = resolve(root, 'tests/e2e/out/shops')
mkdirSync(OUT, { recursive: true })
// Shopify stores list their products at /products.json, which gives a live product page to test
const SHOPIFY = ['https://www.allbirds.com', 'https://www.gymshark.com', 'https://www.tentree.com', 'https://www.taylorstitch.com', 'https://www.outdoorvoices.com']

const ctx = await chromium.launchPersistentContext(resolve(tmpdir(), `fr-shops-${Date.now()}`), {
  channel: 'chromium', headless: true, viewport: { width: 1400, height: 900 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
})
// a live product page, found the way a shopper finds it: the first product link on the shop's front page
async function shopifyProduct(base) {
  const page = await ctx.newPage()
  try {
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 40000 }); await page.waitForTimeout(2500)
    return await page.evaluate(() => [...document.querySelectorAll('a[href*="/products/"]')].map((a) => a.href).find((h) => !h.includes('gift')) || null)
  } catch { return null } finally { await page.close() }
}
const urls = process.argv.slice(2).length ? process.argv.slice(2) : (await (async () => { const out = []; for (const b of SHOPIFY) out.push(await shopifyProduct(b)); return out })()).filter(Boolean)
process.stdout.write(`checking ${urls.length} product pages\n`)
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker')
const rack = () => sw.evaluate(() => chrome.storage.local.get('rack').then((s) => s.rack || []))

for (const [i, url] of urls.entries()) {
  const page = await ctx.newPage()
  const line = { url }
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }); await page.waitForTimeout(4000)
    // the biggest visible image on the first screen is what a shopper would hover
    const box = await page.evaluate(() => {
      const imgs = [...document.images].map((im) => ({ im, r: im.getBoundingClientRect() })).filter(({ r }) => r.width > 150 && r.top < innerHeight && r.bottom > 0)
      imgs.sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)
      const r = imgs[0]?.r
      return r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null
    })
    if (!box) throw new Error('no big image on the first screen')
    const before = (await rack()).length
    await page.mouse.move(box.x + box.w / 2, box.y + box.h / 2); await page.waitForTimeout(300)
    await page.mouse.click(box.x + box.w - 60, Math.max(box.y, 0) + 28); await page.waitForTimeout(800)
    const after = await rack()
    if (after.length === before) line.result = 'NO BUTTON (image not offered or button covered)'
    else { const it = after[0]; Object.assign(line, { title: it.title, price: it.price ? `${it.price.amount} ${it.price.currency}` : null, shop: it.shop, image: it.imageUrl.slice(0, 90) }) }
    await page.screenshot({ path: resolve(OUT, `${i}.png`) })
  } catch (e) { line.result = `ERROR ${e.message.split('\n')[0]}` }
  process.stdout.write(`${JSON.stringify(line)}\n`)
  await page.close()
}
await ctx.close()
