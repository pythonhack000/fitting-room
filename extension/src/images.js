// Image handling in the panel. Shops serve WebP, AVIF and redirects that the try-on API refuses, so every
// image is fetched here (the extension may read any site) and re-encoded as a JPEG under 4 MB.
const MAX_SIDE = 1600, QUALITY = 0.9

export async function toJpeg(blob, maxSide = MAX_SIDE) {
  const bmp = await createImageBitmap(blob)
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height))
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale)
  const canvas = new OffscreenCanvas(w, h), g = canvas.getContext('2d')
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h)   // transparent PNG garments get a white backdrop
  g.drawImage(bmp, 0, 0, w, h); bmp.close()
  return canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY })
}

export async function fetchGarment(url) {
  const res = await fetch(url, { credentials: 'omit' })
  if (!res.ok) throw new Error('The shop did not send this photo. Try another one.')
  return toJpeg(await res.blob())
}

/**
 * Preview used while the server has no Clothsy key: the garment is laid over the shopper's photo and the
 * picture is stamped PREVIEW, so nobody mistakes it for a real try-on.
 */
export async function previewTryon(personBlob, garmentBlob) {
  const [p, gm] = await Promise.all([createImageBitmap(personBlob), createImageBitmap(garmentBlob)])
  const canvas = new OffscreenCanvas(p.width, p.height), g = canvas.getContext('2d')
  g.drawImage(p, 0, 0)
  const gw = p.width * 0.46, gh = gw * (gm.height / gm.width)
  g.globalAlpha = 0.9; g.drawImage(gm, (p.width - gw) / 2, p.height * 0.24, gw, gh); g.globalAlpha = 1
  const band = Math.max(28, p.height * 0.05)
  g.fillStyle = 'rgba(24,24,27,.85)'; g.fillRect(0, p.height - band, p.width, band)
  g.fillStyle = '#fafafa'; g.font = `600 ${Math.round(band * 0.45)}px system-ui, sans-serif`; g.textBaseline = 'middle'
  g.fillText('PREVIEW · server has no try-on key yet', band * 0.4, p.height - band / 2)
  p.close(); gm.close()
  return canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY })
}
