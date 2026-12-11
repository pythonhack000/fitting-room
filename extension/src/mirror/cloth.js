// Prepares the dressed picture for the mirror: keeps the new piece, drops the shopper's own clothes, and
// lets the fabric run a little past its edge so it can fill the body's live outline.
const CHANGED = 36            // summed over three channels: less is camera noise
const COMPARE_WIDTH = 240
const ROW_CHANGED = 0.3       // a row of clothes is the new piece when this much of it changed
const SPREAD = [4, 8, 16, 28] // pixels, on a 1280 wide picture

function pixels(source, width, height) {
  const canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d', { willReadFrequently: true })
  g.filter = 'blur(1px)'
  g.drawImage(source, 0, 0, width, height)
  return g.getImageData(0, 0, width, height).data
}

/** Clears clothes the try-on left as they were, such as the shopper's trousers under a new shirt. */
export function keepNewPiece(parts, before, after) {
  const w = COMPARE_WIDTH, h = Math.round(w * after.height / after.width)
  const a = pixels(before, w, h), b = pixels(after, w, h), scaleX = w / parts.width, scaleY = h / parts.height
  const changed = (x, y) => {
    const i = (Math.min(h - 1, Math.floor(y * scaleY)) * w + Math.min(w - 1, Math.floor(x * scaleX))) * 4
    return Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > CHANGED
  }
  let top = -1, bottom = -1
  for (let y = 0; y < parts.height; y++) {
    let clothes = 0, fresh = 0
    for (let x = 0; x < parts.width; x++) if (parts.data[(y * parts.width + x) * 4]) { clothes++; if (changed(x, y)) fresh++ }
    if (clothes > parts.width * 0.02 && fresh / clothes > ROW_CHANGED) { if (top < 0) top = y; bottom = y }
  }
  if (top < 0) return parts   // the same colour as before: nothing to tell apart by
  const data = parts.data.slice()
  for (let y = 0; y < parts.height; y++) for (let x = 0; x < parts.width; x++) {
    if ((y < top || y > bottom) && !changed(x, y)) data[(y * parts.width + x) * 4] = 0
  }
  return { ...parts, data }
}

/** The fabric alone, spread past its own edge. Alpha falls off with distance from the real edge. */
export function fabric(dressedPicture, parts) {
  const { width, height } = dressedPicture
  const mask = new OffscreenCanvas(parts.width, parts.height), image = new ImageData(parts.width, parts.height)
  for (let i = 0; i < parts.width * parts.height; i++) image.data[i * 4 + 3] = parts.data[i * 4]
  mask.getContext('2d').putImageData(image, 0, 0)
  const cut = new OffscreenCanvas(width, height), c = cut.getContext('2d')
  // the outermost pixels still carry background colour, so the spread starts from just inside the edge
  c.filter = 'blur(2px) contrast(4)'
  c.drawImage(mask, 0, 0, width, height)
  c.filter = 'none'; c.globalCompositeOperation = 'source-in'; c.drawImage(dressedPicture, 0, 0)
  const spread = new OffscreenCanvas(width, height), s = spread.getContext('2d')
  s.drawImage(cut, 0, 0); s.globalCompositeOperation = 'destination-over'
  for (const px of SPREAD) { s.filter = `blur(${px * width / 1280}px)`; s.drawImage(cut, 0, 0); s.drawImage(cut, 0, 0) }
  return spread
}
