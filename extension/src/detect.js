// Finding the garment on any shop page. Pure functions over plain data, so they run in tests too.

const MIN_SIDE = 220                 // product photos are big; icons, swatches and thumbnails are not
const JUNK = /(logo|icon|sprite|badge|banner|avatar|payment|placeholder|flag|rating|star|\.svg|\.gif)/i
const CURRENCY = { '$': 'USD', '€': 'EUR', '£': 'GBP', '₽': 'RUB', '¥': 'JPY', '₹': 'INR', 'TJS': 'TJS', 'USD': 'USD', 'EUR': 'EUR', 'GBP': 'GBP' }

/** @returns {{ amount: number, currency: string } | null} */
export function parsePrice(text, currencyHint) {
  if (text === null || text === undefined) return null
  const s = String(text)
  const sym = Object.keys(CURRENCY).find((c) => s.includes(c))
  const m = s.replace(/\s/g, '').match(/(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,](\d{1,2}))?/)
  if (!m) return null
  const whole = m[1].replace(/[.,]/g, ''), cents = m[2] ? `.${m[2]}` : ''
  const amount = Number(whole + cents)
  if (!Number.isFinite(amount) || amount <= 0) return null
  return { amount, currency: currencyHint || (sym ? CURRENCY[sym] : '') }
}

export function formatPrice(price) {
  if (!price) return ''
  const n = price.amount.toLocaleString('en-US', { minimumFractionDigits: price.amount % 1 ? 2 : 0, maximumFractionDigits: 2 })
  return price.currency ? `${n} ${price.currency}` : n
}

const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
const firstImage = (img) => { const i = asArray(img)[0]; return typeof i === 'string' ? i : i?.url || i?.contentUrl || '' }
const isProduct = (o) => asArray(o?.['@type']).some((t) => /product/i.test(String(t)))

/** Finds a schema.org Product in parsed JSON-LD blocks (objects, arrays or @graph). */
export function productFromJsonLd(blocks) {
  const queue = [...asArray(blocks)]
  while (queue.length) {
    const o = queue.shift()
    if (!o || typeof o !== 'object') continue
    if (Array.isArray(o)) { queue.push(...o); continue }
    if (o['@graph']) queue.push(...asArray(o['@graph']))
    if (!isProduct(o)) continue
    const offer = asArray(o.offers).flatMap((x) => (x?.offers ? asArray(x.offers) : [x]))[0] || {}
    const rawPrice = offer.price ?? offer.lowPrice ?? offer.priceSpecification?.price
    return { title: String(o.name || '').trim(), image: firstImage(o.image), price: parsePrice(rawPrice, offer.priceCurrency || offer.priceSpecification?.priceCurrency) }
  }
  return null
}

/** How likely an <img> is the product photo. 0 means never offer a try-on for it. */
export function scoreImage({ width, height, src = '', alt = '' }) {
  if (!src || src.startsWith('data:') || width < MIN_SIDE || height < MIN_SIDE) return 0
  if (JUNK.test(src) || JUNK.test(alt)) return 0
  const aspect = height / width
  const shape = aspect >= 0.9 && aspect <= 1.8 ? 1 : aspect > 0.6 && aspect < 2.2 ? 0.5 : 0.15   // clothes are shot portrait or square
  return Math.round(Math.min(width * height, 1200 * 1600) / 1000 * shape)
}

/** The biggest URL in a srcset, or the fallback. */
export function bestFromSrcset(srcset, fallback) {
  if (!srcset) return fallback
  const parts = srcset.split(',').map((p) => p.trim().split(/\s+/)).filter((p) => p[0])
  const sized = parts.map(([url, d]) => ({ url, w: parseFloat(d) || 1 })).sort((a, b) => b.w - a.w)
  return sized[0]?.url || fallback
}

const sameAsset = (a, b) => {
  if (!a || !b) return false
  const strip = (u) => { try { const x = new URL(u); return x.hostname + x.pathname.replace(/[_-]\d{2,4}x\d{0,4}/g, '') } catch { return u } }
  return strip(a) === strip(b)
}

const JUNK_ALT = /(^[\w]+(?:[-_][\w]+){2,}$)|\.(jpe?g|png|webp)$|\bimage\s*\d+\b|^(product|image|photo|picture)?\s*\d*$/i
const words = (t) => (t || '').toLowerCase().match(/[a-z0-9]{3,}/g) || []

/** True when the alt text is a file name, "image 2" or empty, i.e. says nothing about the garment. */
export const isJunkAlt = (alt) => !alt || !alt.trim() || JUNK_ALT.test(alt.trim())

/** True when the alt text names the page's product (shared words), as gallery photos usually do. */
export function altNamesProduct(alt, title) {
  const a = new Set(words(alt)), t = words(title)
  return t.length > 0 && t.filter((w) => a.has(w)).length >= Math.min(2, t.length)
}

/**
 * Builds the rack item for a clicked image. The page's Product data names and prices it when the click is
 * on a photo of that product (its main image, a gallery photo whose alt names it, or a photo with no useful
 * alt); a photo of another product on the page (a "you may also like" grid) keeps its own alt and no price.
 */
export function garmentFor({ imageUrl, alt, page }) {
  const p = page.product
  const ofProduct = Boolean(p && (sameAsset(p.image, imageUrl) || page.imageCount <= 1 || altNamesProduct(alt, p.title) || isJunkAlt(alt)))
  const title = (ofProduct && p.title) || (!isJunkAlt(alt) && alt.trim()) || p?.title || page.ogTitle || page.title || 'Garment'
  return {
    imageUrl,
    title: title.replace(/\s+/g, ' ').trim().slice(0, 120),
    price: ofProduct ? p.price : null,
    sizes: ofProduct ? p.sizes || [] : [],
    sizeGuide: ofProduct ? page.sizeGuide || '' : '',
    shop: page.host.replace(/^www\./, ''),
    pageUrl: page.url,
  }
}
