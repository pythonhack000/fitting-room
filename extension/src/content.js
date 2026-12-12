// Runs on every page: when the pointer rests on a product photo, a small "Try on" button appears on it.
// Content scripts cannot be modules, so the detection code is imported dynamically.
(async () => {
  if (window.__fittingRoom) return
  window.__fittingRoom = true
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
  const host = document.createElement('div')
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

  // the mirror hangs beside the product photo, or over its lower corner when the page has no room
  const ASK_TRIES = 3, ASK_PAUSE_MS = 400
  const MIRROR_W = 340, MIRROR_H = 453, GAP = 12
  let mirror = null
  function showMirror(url, photo) {
    mirror?.remove()
    mirror = document.createElement('div')
    const clamp = (v, max) => Math.min(Math.max(GAP, v), Math.max(GAP, max))
    const right = photo.right + GAP, left = photo.left - GAP - MIRROR_W
    const x = right + MIRROR_W <= innerWidth - GAP ? right : left >= GAP ? left : photo.right - MIRROR_W
    mirror.style.cssText = `all:initial;position:fixed;z-index:2147483646;left:${clamp(x, innerWidth - MIRROR_W - GAP)}px;top:${clamp(photo.top, innerHeight - MIRROR_H - GAP)}px;width:${MIRROR_W}px;height:${MIRROR_H}px`
    const inside = mirror.attachShadow({ mode: 'closed' })
    inside.innerHTML = `<style>
      iframe{border:0;width:100%;height:100%;display:block;border-radius:14px;background:#16130f;box-shadow:0 10px 30px rgba(0,0,0,.28)}
      div{position:absolute;inset:0 48px auto 0;height:40px;cursor:grab;touch-action:none} div:active{cursor:grabbing}
      button{all:unset;position:absolute;top:6px;right:6px;width:34px;height:34px;text-align:center;font:24px/32px sans-serif;color:#fff;text-shadow:0 1px 4px #000;cursor:pointer}
      button:focus-visible{outline:2px solid #fff;border-radius:6px}
    </style><iframe title="Live mirror"></iframe><div></div><button type="button" aria-label="Close the mirror">×</button>`
    inside.querySelector('iframe').src = url
    const box = mirror
    inside.querySelector('button').onclick = () => box.remove()
    const bar = inside.querySelector('div')
    bar.onpointerdown = (down) => {
      const { left: l, top: t } = box.getBoundingClientRect()
      bar.setPointerCapture(down.pointerId)
      bar.onpointermove = (e) => {
        box.style.left = `${clamp(l + e.clientX - down.clientX, innerWidth - MIRROR_W - GAP)}px`
        box.style.top = `${clamp(t + e.clientY - down.clientY, innerHeight - MIRROR_H - GAP)}px`
      }
      bar.onpointerup = () => { bar.onpointermove = null }
    }
    document.documentElement.appendChild(box)
  }

  // a sleeping service worker sometimes misses the first message; only a reloaded extension needs a page reload
  async function ask(msg) {
    for (let tries = 1; ; tries++) {
      try { return await chrome.runtime.sendMessage(msg) } catch (err) {
        if (!chrome.runtime?.id || tries === ASK_TRIES) throw err
        await new Promise((done) => setTimeout(done, ASK_PAUSE_MS))
      }
    }
  }

  btn.addEventListener('click', async (e) => {
    e.preventDefault(); e.stopPropagation()
    if (!target) return
    const imageUrl = new URL(detect.bestFromSrcset(target.srcset, target.currentSrc || target.src), location.href).href
    const item = detect.garmentFor({ imageUrl, alt: target.alt, page: await pageInfo() })
    try {
      const photo = target.getBoundingClientRect()
      const { url } = await ask({ type: 'open-mirror', item })
      if (!url) throw new Error('no mirror')
      showMirror(url, photo)
      label.textContent = 'In the mirror'; btn.className = 'done'
    } catch {
      label.textContent = chrome.runtime?.id ? 'Try again' : 'Reload the page'
    }
  })
})()
