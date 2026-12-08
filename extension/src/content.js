// Runs on every page: when the pointer rests on a product photo, a small "Try on" button appears on it.
// Content scripts cannot be modules, so the detection code is imported dynamically.
(async () => {
  if (window.__fittingRoom) return
  window.__fittingRoom = true
  const detect = await import(chrome.runtime.getURL('src/detect.js'))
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
  function pageInfo() {
    const found = detect.productFromJsonLd(readJsonLd())
    const product = found ? { ...found, image: absolute(found.image) } : meta('og:image') ? { title: meta('og:title'), image: absolute(meta('og:image')), price: detect.parsePrice(meta('product:price:amount') || meta('og:price:amount'), meta('product:price:currency') || meta('og:price:currency')) } : null
    return {
      url: location.href, host: location.hostname, title: document.title, ogTitle: meta('og:title'),
      product,
      imageCount: [...document.images].filter((i) => scoreOf(i) > 0).length,
    }
  }

  // the button lives in a closed shadow root so shop CSS cannot restyle it
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;z-index:2147483647;top:0;left:0;display:none'
  const root = host.attachShadow({ mode: 'closed' })
  root.innerHTML = `<style>
    button{all:unset;cursor:pointer;font:600 13px/1 system-ui,-apple-system,Segoe UI,sans-serif;color:#fafafa;background:#18181b;
      padding:9px 12px 9px 10px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.25);display:flex;gap:7px;align-items:center}
    button:hover{background:#27272a} button:focus-visible{outline:2px solid #f59e0b;outline-offset:2px}
    i{width:8px;height:8px;border-radius:50%;background:#f59e0b;display:inline-block}
    .done i{background:#22c55e}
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

  document.addEventListener('mouseover', (e) => {
    const img = e.target instanceof HTMLImageElement ? e.target : null
    if (!img) return
    if (scoreOf(img) <= 0) return
    clearTimeout(hideTimer); target = img; label.textContent = 'Try on'; btn.className = ''; place(img)
  }, { passive: true })
  document.addEventListener('mouseout', (e) => { if (e.target === target) hideSoon() }, { passive: true })
  host.addEventListener('mouseenter', () => clearTimeout(hideTimer))
  host.addEventListener('mouseleave', hideSoon)
  addEventListener('scroll', () => { if (target) place(target) }, { passive: true })

  btn.addEventListener('click', async (e) => {
    e.preventDefault(); e.stopPropagation()
    if (!target) return
    const imageUrl = new URL(detect.bestFromSrcset(target.srcset, target.currentSrc || target.src), location.href).href
    const item = detect.garmentFor({ imageUrl, alt: target.alt, page: pageInfo() })
    try {
      await chrome.runtime.sendMessage({ type: 'add-item', item, tryNow: true })
      label.textContent = 'In your fitting room'; btn.className = 'done'
    } catch {
      label.textContent = 'Reload the page'
    }
  })
})()
