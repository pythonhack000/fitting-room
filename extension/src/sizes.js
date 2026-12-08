// Sizes on a product page and whether the shopper's own size is in stock. Pure, so it runs in tests too.

const SIZE_OPTION = /^(size|sizes|größe|grösse|taille|talla|taglia|maat|rozmiar|beden|размер)$/i
const SIZE_GUIDE = /size\s*(guide|chart|table|help)|sizing|fit\s*guide|find\s+your\s+(size|fit)|größentabelle|guide\s+des\s+tailles|guía\s+de\s+tallas|guida\s+alle\s+taglie|таблица\s+размеров|размерная\s+сетка/i
const MAX_LINK_TEXT = 40
const asArray = (v) => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])

/** Merges variants of one size (one per colour) into one entry that is in stock when any of them is. */
function merge(pairs) {
  const order = [], stock = new Map()
  for (const { size, available } of pairs) {
    const s = String(size ?? '').trim()
    if (!s) continue
    if (!stock.has(s)) order.push(s)
    stock.set(s, Boolean(stock.get(s)) || Boolean(available))
  }
  return order.map((size) => ({ size, available: stock.get(size) }))
}

/** Sizes from a Shopify product (`/products/<handle>.js`). Options come as names or as { name } objects. */
export function sizesFromShopify(product) {
  const options = asArray(product?.options).map((o) => (typeof o === 'string' ? o : o?.name || ''))
  const at = options.findIndex((name) => SIZE_OPTION.test(name.trim()))
  if (at < 0) return []
  return merge(asArray(product.variants).map((v) => ({ size: v?.[`option${at + 1}`], available: v?.available })))
}

const inStock = (offers) => asArray(offers).some((o) => !o?.availability || /InStock|LimitedAvailability|PreOrder/i.test(String(o.availability)))

/** Sizes from schema.org JSON-LD: a ProductGroup (or Product) whose hasVariant entries carry a size. */
export function sizesFromJsonLd(blocks) {
  const queue = [...asArray(blocks)]
  while (queue.length) {
    const o = queue.shift()
    if (!o || typeof o !== 'object') continue
    if (Array.isArray(o)) { queue.push(...o); continue }
    if (o['@graph']) queue.push(...asArray(o['@graph']))
    const variants = asArray(o.hasVariant).filter((v) => v?.size)
    if (variants.length) return merge(variants.map((v) => ({ size: typeof v.size === 'object' ? v.size.name : v.size, available: inStock(v.offers) })))
  }
  return []
}

/** True for the short link or button text shops use for their size chart. */
export const isSizeGuideText = (text) => {
  const t = (text || '').replace(/\s+/g, ' ').trim()
  return t.length > 0 && t.length <= MAX_LINK_TEXT && SIZE_GUIDE.test(t)
}

const norm = (s) => String(s).toUpperCase().replace(/\s+/g, '')
const matches = (shopSize, mine) => norm(shopSize) === norm(mine) || String(shopSize).split(/[\/|,]/).some((part) => norm(part) === norm(mine))

/** One line for the shopper: is my size there, and if not, what is. Empty when the shop lists no sizes. */
export function sizeNote(sizes, mySize) {
  if (!sizes?.length) return ''
  const open = sizes.filter((s) => s.available).map((s) => s.size)
  const rest = open.length ? `${open.join(', ')} in stock` : 'nothing else in stock'
  const mine = (mySize || '').trim()
  if (!mine) return open.length ? `In stock: ${open.join(', ')}` : 'Sold out'
  const hit = sizes.find((s) => matches(s.size, mine))
  if (!hit) return `No ${mine.toUpperCase()} here · ${rest}`
  if (hit.available) return `Your size ${hit.size} is in stock`
  const others = open.filter((s) => s !== hit.size)
  return `${hit.size} is sold out · ${others.length ? `${others.join(', ')} in stock` : 'nothing else in stock'}`
}

/** true: in stock in my size, false: listed but not in my size, null: the shop listed no sizes. */
export function fitsSize(sizes, mySize) {
  if (!sizes?.length || !(mySize || '').trim()) return null
  return sizes.some((s) => s.available && matches(s.size, mySize.trim()))
}

/** One line for a whole look, so a piece that will not fit is caught before anyone buys it. */
export function sizeVerdict(items, mySize) {
  const fits = items.map((it) => fitsSize(it.sizes, mySize))
  const misses = fits.filter((f) => f === false).length
  if (misses) return items.length === 1 ? 'Not in your size' : `${misses} of ${items.length} pieces not in your size`
  return fits.length && fits.every((f) => f === true) ? 'All in your size' : ''
}

/** Shop-provided URLs end up in href attributes, so only http(s) links are kept. */
export function safeHref(url) {
  try { const u = new URL(url); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : '' } catch { return '' }
}
