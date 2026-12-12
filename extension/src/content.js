// Runs on every page: when the pointer rests on a product photo, a small "Try on" button appears on it.
// Content scripts cannot be modules, so the detection code is imported dynamically.
(async () => {
  // a copy injected again after the extension reloads replaces the old one, which goes quiet
  const alive = () => Boolean(chrome.runtime?.id)
  if (window.__fittingRoom?.alive()) return
  window.__fittingRoom = { alive }
  const detect = await import(chrome.runtime.getURL('src/detect.js'))
  const sizes = await import(chrome.runtime.getURL('src/sizes.js'))
  const HIDE_AFTER_MS = 900

  function readJsonLd() {
    return [...document.querySelectorAll('script[type="application/ld+json"]')].flatMap((s) => {
      try { return [JSON.parse(s.textContent)] } catch { return [] }
    })
  }
  const meta = (p) => document.querySelector(`meta[property="${p}"], meta[name="${p}"]`)?.content || ''
  const scoreOf = (img) => {
    const r = img.getBoundingClientRect()
    return detect.scoreImage({ width: Math.min(r.width, img.naturalWidth || r.width), height: Math.min(r.height, img.naturalHeight || r.height), src: img.currentSrc || img.src, alt: img.alt })
  }
  const absolute = (u) => { try { return u ? new URL(u, location.href).href : '' } catch { return '' } }
  const metaPrice = () => detect.parsePrice(meta('product:price:amount') || meta('og:price:amount'), meta('product:price:currency') || meta('og:price:currency') || undefined)
  // every Shopify product page also answers at <path>.js with the price in cents and every variant's stock
  let shopifyCache
  function shopifyProduct() {
    const m = location.pathname.match(/^(.*\/products\/[^/?#]+)/)
    if (!m) return Promise.resolve(null)
    shopifyCache ??= fetch(`${location.origin}${m[1]}.js`, { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null)
    return shopifyCache
  }
  const shopifyPrice = (j) => {
    const cents = Number(j?.price)
    return cents > 0 ? { amount: cents / 100, currency: meta('og:price:currency') || meta('product:price:currency') || '' } : null
  }
  // the shop's own size chart link, when it is a real page (many shops open it in a dialog instead)
  const sizeGuideLink = () => [...document.querySelectorAll('a[href]')].find((a) => sizes.isSizeGuideText(a.textContent) && sizes.safeHref(a.href))?.href || ''

  async function pageInfo() {
    const ld = readJsonLd(), found = detect.productFromJsonLd(ld)
    let product = found ? { ...found, image: absolute(found.image) } : meta('og:image') ? { title: meta('og:title'), image: absolute(meta('og:image')), price: metaPrice() } : null
    if (product) {
      const ldSizes = sizes.sizesFromJsonLd(ld)
      const shopify = !product.price || !ldSizes.length ? await shopifyProduct() : null
      product = { ...product, price: product.price || metaPrice() || shopifyPrice(shopify), sizes: ldSizes.length ? ldSizes : sizes.sizesFromShopify(shopify) }
    }
    return {
      url: location.href, host: location.hostname, title: document.title, ogTitle: meta('og:title'),
      product, sizeGuide: sizeGuideLink(),
      imageCount: [...document.images].filter((i) => scoreOf(i) > 0).length,
    }
  }

  // the button lives in a closed shadow root so shop CSS cannot restyle it
  // a copy left behind by an earlier version of the extension steps aside for this one
  document.querySelectorAll('[data-fitting-room]').forEach((old) => old.remove())
  const host = document.createElement('div')
  host.dataset.fittingRoom = ''
  host.style.cssText = 'position:fixed;z-index:2147483647;top:0;left:0;display:none'
  const root = host.attachShadow({ mode: 'closed' })
  root.innerHTML = `<style>
    button{all:unset;cursor:pointer;font:500 12px/1 ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif;color:#faf9f7;background:#141414;
      padding:8px 14px;border-radius:999px;box-shadow:0 1px 6px rgba(0,0,0,.18);display:flex;gap:6px;align-items:center;letter-spacing:.01em}
    button:hover{background:#2a2a2a} button:focus-visible{outline:1.5px solid #141414;outline-offset:3px}
    i{display:none} .done i{display:inline-block;width:5px;height:5px;border-radius:50%;background:#faf9f7}
  </style><button type="button" aria-label="Try this on in Fitting Room"><i></i><span>Try on</span></button>`
  document.documentElement.appendChild(host)
  const btn = root.querySelector('button'), label = root.querySelector('span')
  let target = null, hideTimer = 0

  function place(img) {
    const r = img.getBoundingClientRect()
    host.style.transform = `translate(${Math.max(8, r.right - 112)}px, ${Math.max(8, r.top + 12)}px)`
    host.style.display = 'block'
  }
  const hideSoon = () => { clearTimeout(hideTimer); hideTimer = setTimeout(() => { host.style.display = 'none'; target = null }, HIDE_AFTER_MS) }

  // shops often lay a transparent zoom or link layer over the photo, so look through every layer under the pointer
  const imageAt = (x, y) => document.elementsFromPoint(x, y).find((el) => el instanceof HTMLImageElement && scoreOf(el) > 0) || null
  let lastMove = 0
  document.addEventListener('mousemove', (e) => {
    if (!alive()) return
    if (e.timeStamp - lastMove < 120) return
    lastMove = e.timeStamp
    if (host.contains(e.target)) return
    const img = imageAt(e.clientX, e.clientY)
    if (!img) { if (target) hideSoon(); return }
    clearTimeout(hideTimer)
    if (img !== target) { target = img; label.textContent = 'Try on'; btn.className = '' }
    place(img)
  }, { passive: true })
  host.addEventListener('mouseenter', () => clearTimeout(hideTimer))
  host.addEventListener('mouseleave', hideSoon)
  addEventListener('scroll', () => { if (target) place(target) }, { passive: true })

  // the mirror waits in the lower right corner like a video call: drag it by its top edge, or drop a product photo on it
  const GAP = 16, DRAG_MIN_PX = 120
  let mirror = null, dragged = null
  const mirrorSize = () => { const w = Math.round(Math.min(520, Math.max(320, innerWidth * 0.36))); return [w, Math.round(w * 9 / 16)] }

  function mirrorBox() {
    if (mirror?.isConnected) return mirror
    const [w, h] = mirrorSize(), box = document.createElement('div')
    const clamp = (v, max) => Math.min(Math.max(GAP, v), Math.max(GAP, max))
    box.style.cssText = `all:initial;position:fixed;z-index:2147483646;left:${innerWidth - w - GAP}px;top:${innerHeight - h - GAP}px;width:${w}px;height:${h}px`
    const inside = box.attachShadow({ mode: 'closed' })
    inside.innerHTML = `<style>
      iframe{border:0;width:100%;height:100%;display:block;border-radius:14px;background:#16130f;box-shadow:0 10px 30px rgba(0,0,0,.28)}
      div{position:absolute;inset:0 48px auto 0;height:40px;cursor:grab;touch-action:none} div:active{cursor:grabbing}
      button{all:unset;position:absolute;top:6px;right:6px;width:34px;height:34px;text-align:center;font:24px/32px sans-serif;color:#fff;text-shadow:0 1px 4px #000;cursor:pointer}
      button:focus-visible{outline:2px solid #fff;border-radius:6px}
      p{all:unset;position:absolute;inset:0;display:none;place-items:center;border-radius:14px;border:2px dashed #faf9f7;background:rgba(22,19,15,.8);color:#faf9f7;font:500 15px/1.4 system-ui,sans-serif}
      :host(.drop) p{display:grid}
    </style><iframe title="Live mirror"></iframe><div></div><button type="button" aria-label="Close the mirror">×</button><p>Drop it here to try it on</p>`
    box.frame = inside.querySelector('iframe')
    inside.querySelector('button').onclick = () => box.remove()
    const bar = inside.querySelector('div')
    bar.onpointerdown = (down) => {
      const { left: l, top: t } = box.getBoundingClientRect()
      bar.setPointerCapture(down.pointerId)
      bar.onpointermove = (e) => {
        box.style.left = `${clamp(l + e.clientX - down.clientX, innerWidth - w - GAP)}px`
        box.style.top = `${clamp(t + e.clientY - down.clientY, innerHeight - h - GAP)}px`
      }
      bar.onpointerup = () => { bar.onpointermove = null }
    }
    const drop = inside.querySelector('p')
    drop.ondragover = (e) => e.preventDefault()
    drop.ondrop = (e) => { e.preventDefault(); const img = dragged; dragged = null; box.classList.remove('drop'); if (img) tryOn(img).catch(() => {}) }
    document.documentElement.appendChild(box)
    return (mirror = box)
  }

  // only a reloaded extension needs a page reload
  function ask(msg) {
    return new Promise((answer, fail) => {
      const port = chrome.runtime.connect({ name: 'ask' })
      port.onMessage.addListener(answer)
      port.onDisconnect.addListener(() => fail(new Error('no answer')))
      port.postMessage(msg)
    })
  }

  async function tryOn(img) {
    const imageUrl = new URL(detect.bestFromSrcset(img.srcset, img.currentSrc || img.src), location.href).href
    const item = detect.garmentFor({ imageUrl, alt: img.alt, page: await pageInfo() })
    const { url } = await ask({ type: 'open-mirror', item })
    if (!url) throw new Error('no mirror')
    mirrorBox().frame.src = url
  }

  // shops wrap photos in links, so a drag may start on the link around the picture
  addEventListener('dragstart', (e) => {
    if (!alive()) return
    const img = e.target instanceof HTMLImageElement ? e.target : e.target.querySelector?.('img')
    if (!img || img.getBoundingClientRect().width < DRAG_MIN_PX) return
    dragged = img; mirrorBox().classList.add('drop')
  }, true)
  addEventListener('dragend', () => {
    dragged = null
    if (!mirror) return
    mirror.classList.remove('drop')
    if (!mirror.frame.getAttribute('src')) { mirror.remove(); mirror = null }
  }, true)

  btn.addEventListener('click', async (e) => {
    e.preventDefault(); e.stopPropagation()
    if (!target) return
    try {
      await tryOn(target)
      label.textContent = 'In the mirror'; btn.className = 'done'
    } catch {
      label.textContent = chrome.runtime?.id ? 'Try again' : 'Reload the page'
    }
  })
})()
