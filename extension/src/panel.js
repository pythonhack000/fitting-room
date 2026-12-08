// The fitting room: your photo, the rack of pieces from every shop, try-ons, outfits and side-by-side looks.
import { toggle, removeItem, shopsIn, totalPrice, COMPARE_MAX, OUTFIT_MAX } from './rack.js'
import { formatPrice } from './detect.js'
import { toJpeg, fetchGarment, previewTryon } from './images.js'
import { health, uploadImage, startTryon, resultImage } from './api.js'
import * as store from './store.js'

const $ = (id) => document.getElementById(id)
const STATUS_MS = 6000
let state = { rack: [], compare: [], outfit: [], consent: false, looks: [], photo: null, busy: false, compareKeys: [] }
let statusTimer = 0

function say(text, isError = false) {
  const el = $('status'); el.textContent = text; el.className = isError ? 'status err' : 'status'; el.hidden = false
  clearTimeout(statusTimer); statusTimer = setTimeout(() => { el.hidden = true }, isError ? STATUS_MS * 2 : STATUS_MS)
}
const objectUrls = new Set()
function urlFor(blob) { const u = URL.createObjectURL(blob); objectUrls.add(u); return u }
function releaseUrls() { objectUrls.forEach((u) => URL.revokeObjectURL(u)); objectUrls.clear() }
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, '') } catch { return '' } }

// ---------- rendering (text from shop pages is only ever set as textContent) ----------
function renderPhoto() {
  const img = $('photoImg'), has = Boolean(state.photo)
  $('photo').classList.toggle('has', has); img.hidden = !has; $('photoRemove').hidden = !has
  if (has) img.src = urlFor(state.photo)
  $('consent').checked = state.consent
}

function renderRack() {
  const list = $('rack'), tpl = $('rackItem')
  list.replaceChildren()
  $('rackEmpty').hidden = state.rack.length > 0; $('rackCount').textContent = state.rack.length
  for (const item of state.rack) {
    const li = tpl.content.firstElementChild.cloneNode(true)
    li.querySelector('.thumb').src = item.imageUrl
    li.querySelector('.thumb').alt = item.title
    li.querySelector('.title').textContent = item.title
    li.querySelector('.meta').textContent = [item.shop, formatPrice(item.price)].filter(Boolean).join(' · ')
    const cmp = li.querySelector('.cmp'), out = li.querySelector('.out')
    const inCmp = state.compare.includes(item.id), outAt = state.outfit.indexOf(item.id)
    cmp.setAttribute('aria-pressed', String(inCmp)); cmp.disabled = !inCmp && state.compare.length >= COMPARE_MAX
    out.setAttribute('aria-pressed', String(outAt >= 0)); out.textContent = outAt >= 0 ? `Outfit ${outAt + 1}` : 'Outfit'
    out.disabled = outAt < 0 && state.outfit.length >= OUTFIT_MAX
    li.querySelector('.try').addEventListener('click', () => run([item], 'single'))
    cmp.addEventListener('click', () => select('compare', item.id, COMPARE_MAX))
    out.addEventListener('click', () => select('outfit', item.id, OUTFIT_MAX))
    li.querySelector('.remove').addEventListener('click', () => removeFromRack(item.id))
    list.append(li)
  }
  renderBar()
}

function renderBar() {
  const pick = (ids) => ids.map((id) => state.rack.find((x) => x.id === id)).filter(Boolean)
  const cmp = pick(state.compare), out = pick(state.outfit)
  const mode = out.length >= 2 ? 'outfit' : cmp.length >= 2 ? 'compare' : null
  $('bar').hidden = !mode
  if (!mode) return
  const items = mode === 'outfit' ? out : cmp, shops = shopsIn(state.rack, items.map((x) => x.id)).length
  const total = totalPrice(items)
  $('barTitle').textContent = mode === 'outfit' ? `Outfit of ${items.length} pieces` : `Compare ${items.length} pieces`
  $('barSub').textContent = [`from ${shops} ${shops === 1 ? 'shop' : 'shops'}`, mode === 'outfit' && total ? formatPrice(total) : ''].filter(Boolean).join(' · ')
  $('barGo').textContent = mode === 'outfit' ? 'Try on together' : 'Try on all'
  $('barGo').onclick = () => (mode === 'outfit' ? run(out, 'outfit') : runCompare(cmp))
}

function lookCard(look) {
  const fig = $('lookCard').content.firstElementChild.cloneNode(true)
  const names = look.items.map((x) => x.title).join(' and ')
  fig.querySelector('img').src = urlFor(look.blob)
  fig.querySelector('img').alt = `AI-generated preview of you wearing ${names}`
  if (look.preview) fig.querySelector('.ai').textContent = 'Preview only: the server has no try-on key yet.'
  const ul = fig.querySelector('.pieces')
  for (const it of look.items) {
    const li = document.createElement('li'), a = document.createElement('a'), shop = document.createElement('span')
    a.href = it.pageUrl; a.target = '_blank'; a.rel = 'noopener'; a.textContent = it.title
    shop.className = 'shop'; shop.textContent = ` ${[it.shop, formatPrice(it.price)].filter(Boolean).join(' · ')}`
    li.append(a, shop); ul.append(li)
  }
  const total = look.items.length > 1 ? totalPrice(look.items) : null
  fig.querySelector('.total').textContent = total ? `Together ${formatPrice(total)}` : ''
  fig.querySelector('.del').addEventListener('click', async () => { await store.deleteLook(look.key); await loadLooks() })
  return fig
}

function renderLooks() {
  releaseUrls(); renderPhoto()
  $('looks').replaceChildren(...state.looks.map(lookCard))
  $('looksEmpty').hidden = state.looks.length > 0; $('looksCount').textContent = state.looks.length
  const side = state.compareKeys.map((k) => state.looks.find((l) => l.key === k)).filter(Boolean)
  $('compare').hidden = side.length < 2
  $('compareGrid').replaceChildren(...side.map(lookCard))
}

function showTab(name) {
  $('tabRack').setAttribute('aria-selected', String(name === 'rack')); $('tabLooks').setAttribute('aria-selected', String(name === 'looks'))
  $('rackView').hidden = name !== 'rack'; $('looksView').hidden = name !== 'looks'
}

// ---------- actions ----------
async function select(list, id, max) {
  state = { ...state, [list]: toggle(state[list], id, max) }
  await store.setState({ [list]: state[list] }); renderRack()
}
async function removeFromRack(id) {
  state = { ...state, rack: removeItem(state.rack, id), compare: state.compare.filter((x) => x !== id), outfit: state.outfit.filter((x) => x !== id) }
  await store.setState({ rack: state.rack, compare: state.compare, outfit: state.outfit }); renderRack()
}

function ready() {
  if (!state.photo) { say('Add a full-length photo of yourself first.', true); return false }
  if (!state.consent) { say('Tick the box to confirm you are 18 or older and agree to the try-on.', true); return false }
  return true
}

// One try-on, or an outfit: each next garment goes on the previous result.
async function tryChain(items) {
  let person = state.photo, last = null
  for (const [i, item] of items.entries()) {
    say(items.length > 1 ? `Trying on ${i + 1} of ${items.length}: ${item.title}` : `Trying on ${item.title}. This takes about half a minute.`)
    const garment = await fetchGarment(item.imageUrl)
    const [p, g] = await Promise.all([uploadImage(person), uploadImage(garment)])
    last = await startTryon({ personImageId: p.id, garmentImageId: g.id, personKey: p.key, garmentKey: g.key, title: item.title })
    person = last.mock ? await previewTryon(person, garment) : await resultImage(last.key)
  }
  const look = { key: last.key, at: Date.now(), items: items.map(({ id, title, shop, price, pageUrl, imageUrl }) => ({ id, title, shop, price, pageUrl, imageUrl })), blob: person, preview: Boolean(last.mock) }
  await store.saveLook(look)
  return look
}

async function guarded(fn) {
  if (state.busy || !ready()) return
  state = { ...state, busy: true }; document.body.classList.add('busy')
  try { await fn() } catch (e) { say(e?.message || 'That try-on did not work. Try again.', true) }
  finally { state = { ...state, busy: false }; document.body.classList.remove('busy') }
}

const run = (items, kind) => guarded(async () => {
  const look = await tryChain(items)
  if (kind === 'outfit') { state = { ...state, outfit: [] }; await store.setState({ outfit: [] }) }
  state = { ...state, compareKeys: [] }
  await loadLooks(); showTab('looks'); renderRack()
  say(look.preview ? 'Saved a preview. Real try-ons start once the server has its key.' : 'Saved to Looks.')
})

// Compare runs one try-on per piece, one after another (the API allows 12 a minute), then shows them side by side.
const runCompare = (items) => guarded(async () => {
  const keys = []
  for (const item of items) keys.push((await tryChain([item])).key)
  state = { ...state, compare: [], compareKeys: keys }; await store.setState({ compare: [] })
  await loadLooks(); showTab('looks'); renderRack(); say('Side by side, newest pieces first.')
})

async function loadLooks() { state = { ...state, looks: await store.allLooks() }; renderLooks() }

async function takePending() {
  const { pending } = await store.getState('pending')
  if (!pending) return
  await store.setState({ pending: null })
  const item = state.rack.find((x) => x.id === pending)
  showTab('rack')
  if (item && state.photo && state.consent) run([item], 'single')
  else if (item) say(`${item.title} is on your rack. Add your photo to try it on.`)
}

// ---------- start ----------
async function init() {
  const s = await store.getState(['rack', 'compare', 'outfit', 'consent'])
  state = { ...state, rack: s.rack || [], compare: s.compare || [], outfit: s.outfit || [], consent: Boolean(s.consent), photo: (await store.loadPhoto()) || null }
  renderRack(); await loadLooks()
  $('tabRack').onclick = () => showTab('rack'); $('tabLooks').onclick = () => showTab('looks')
  $('compareClose').onclick = () => { state = { ...state, compareKeys: [] }; renderLooks() }
  $('consent').onchange = async (e) => { state = { ...state, consent: e.target.checked }; await store.setState({ consent: state.consent }) }
  $('photoInput').onchange = async (e) => {
    const file = e.target.files?.[0]; if (!file) return
    try { const jpeg = await toJpeg(file); await store.savePhoto(jpeg); state = { ...state, photo: jpeg }; renderPhoto(); say('Photo saved on this computer.') }
    catch { say('That photo could not be read. Use a JPEG or PNG.', true) }
    e.target.value = ''
  }
  $('photoRemove').onclick = async () => { await store.deletePhoto(); state = { ...state, photo: null }; renderPhoto() }
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.rack) { state = { ...state, rack: changes.rack.newValue || [] }; renderRack() }
    if (changes.pending?.newValue) takePending()
  })
  takePending()
  health().then((h) => {
    $('mode').textContent = h.mode === 'live' ? (h.credits === null ? 'Live' : `Live · ${h.credits} credits`) : 'Preview mode'
    $('mode').className = `mode ${h.mode === 'live' ? 'live' : 'preview'}`
  }, () => { $('mode').textContent = 'Server offline'; $('mode').className = 'mode down' })
}
init()
