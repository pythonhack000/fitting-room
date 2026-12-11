// The fitting room: your photo, the rack of pieces from every shop, try-ons, outfits and side-by-side looks.
import { toggle, removeItem, shopsIn, totalPrice, winner, COMPARE_MAX, OUTFIT_MAX } from './rack.js'
import { formatPrice } from './detect.js'
import { toJpeg, fetchGarment, previewTryon } from './images.js'
import { health, uploadImage, startTryon, resultImage, createShare, deleteShare, createPoll, pollTally, deletePoll } from './api.js'
import { sizeNote, sizeVerdict, safeHref } from './sizes.js'
import * as store from './store.js'

const $ = (id) => document.getElementById(id)
const STATUS_MS = 6000
const POLL_REFRESH_MS = 20000
let state = { rack: [], compare: [], outfit: [], consent: false, mySize: '', poll: null, looks: [], photo: null, busy: false, compareKeys: [] }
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
  if (document.activeElement !== $('mySize')) $('mySize').value = state.mySize
}

// "Your size M is in stock" plus the shop's size chart, from what the product page listed
function fitLine(el, item) {
  const note = sizeNote(item.sizes, state.mySize), guide = safeHref(item.sizeGuide)
  el.replaceChildren(); el.classList.toggle('miss', Boolean(state.mySize) && /sold out|^No /.test(note))
  if (note) el.append(note)
  if (guide) {
    const a = document.createElement('a'); a.href = guide; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Size guide'
    el.append(note ? ' · ' : '', a)
  }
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
    fitLine(li.querySelector('.fit'), item)
    const cmp = li.querySelector('.cmp'), out = li.querySelector('.out')
    const inCmp = state.compare.includes(item.id), outAt = state.outfit.indexOf(item.id)
    cmp.setAttribute('aria-pressed', String(inCmp)); cmp.disabled = !inCmp && state.compare.length >= COMPARE_MAX
    out.setAttribute('aria-pressed', String(outAt >= 0)); out.textContent = outAt >= 0 ? `Outfit · ${outAt + 1}` : 'Outfit'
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
  const fit = mode === 'outfit' ? sizeVerdict(items, state.mySize) : ''
  $('barSub').textContent = [`from ${shops} ${shops === 1 ? 'shop' : 'shops'}`, mode === 'outfit' && total ? formatPrice(total) : '', fit].filter(Boolean).join(' · ')
  $('barSub').classList.toggle('miss', /not in your size/i.test(fit))
  $('barGo').textContent = mode === 'outfit' ? 'Try on together' : 'Try on all'
  $('barGo').onclick = () => (mode === 'outfit' ? run(out, 'outfit') : runCompare(cmp))
}

function lookCard(look) {
  const fig = $('lookCard').content.firstElementChild.cloneNode(true)
  const names = look.items.map((x) => x.title).join(' and ')
  fig.querySelector('img').src = urlFor(look.blob)
  fig.querySelector('img').alt = `AI-generated preview of you wearing ${names}`
  if (look.preview) fig.querySelector('.ai').textContent = 'Preview · no try-on key yet'
  const ul = fig.querySelector('.pieces')
  for (const it of look.items) {
    const li = document.createElement('li'), a = document.createElement('a'), shop = document.createElement('span'), fit = document.createElement('span')
    a.href = safeHref(it.pageUrl); a.target = '_blank'; a.rel = 'noopener'; a.textContent = it.title
    shop.className = 'shop'; shop.textContent = ` ${[it.shop, formatPrice(it.price)].filter(Boolean).join(' · ')}`
    fit.className = 'fit'; fitLine(fit, it)
    li.append(a, shop, fit); ul.append(li)
  }
  const total = look.items.length > 1 ? totalPrice(look.items) : null
  fig.querySelector('.total').textContent = total ? `Together ${formatPrice(total)}` : ''
  const verdict = fig.querySelector('.verdict'), v = sizeVerdict(look.items, state.mySize)
  verdict.textContent = v; verdict.classList.toggle('miss', /not in your size/i.test(v))
  const share = fig.querySelector('.share'), unshare = fig.querySelector('.unshare')
  share.hidden = look.preview; share.textContent = look.share ? 'Copy link' : 'Share'; unshare.hidden = !look.share
  share.addEventListener('click', () => shareLook(look))
  unshare.addEventListener('click', () => stopSharing(look))
  fig.querySelector('.del').addEventListener('click', () => removeLook(look))
  return fig
}

function renderLooks() {
  releaseUrls(); renderPhoto()
  $('looks').replaceChildren(...state.looks.map(lookCard))
  $('looksEmpty').hidden = state.looks.length > 0; $('looksCount').textContent = state.looks.length
  const side = state.compareKeys.map((k) => state.looks.find((l) => l.key === k)).filter(Boolean)
  $('compare').hidden = side.length < 2
  $('askFriends').hidden = side.some((l) => l.preview)   // previews never leave this computer
  $('compareGrid').replaceChildren(...side.map(lookCard))
  renderPoll()
}

function renderPoll() {
  const p = state.poll
  $('poll').hidden = !p
  if (!p) return
  const top = Math.max(0, ...(p.votes || []))
  $('pollVotes').replaceChildren(...p.options.map((o, i) => {
    const li = document.createElement('li'), name = document.createElement('span'), n = document.createElement('span'), votes = p.votes?.[i] ?? 0
    name.className = 'name'; name.textContent = `${'ABCD'[i]} · ${o.title}`
    n.className = 'n'; n.textContent = `${votes} ${votes === 1 ? 'vote' : 'votes'}`
    li.classList.toggle('lead', top > 0 && votes === top)
    li.append(name, n); return li
  }))
  renderBuy()
}

// friends picked a look: one button opens every piece of it in its own shop
function renderBuy() {
  const i = winner(state.poll?.votes), option = i === null ? null : state.poll.options[i]
  const items = option?.items || []
  $('buy').hidden = !items.some((it) => safeHref(it.pageUrl))
  if ($('buy').hidden) return
  const total = items.length > 1 ? totalPrice(items) : items[0]?.price
  const fit = sizeVerdict(items, state.mySize), shops = new Set(items.map((x) => x.shop)).size
  $('buyTitle').textContent = `Friends picked ${'ABCD'[i]}`
  $('buySub').textContent = [`${items.length} ${items.length === 1 ? 'piece' : 'pieces'} from ${shops} ${shops === 1 ? 'shop' : 'shops'}`, total ? formatPrice(total) : '', fit].filter(Boolean).join(' · ')
  $('buySub').classList.toggle('miss', /not in your size/i.test(fit))
  $('buyGo').textContent = items.length > 1 ? 'Buy the winner' : 'Buy it'
}

async function buyWinner() {
  const option = state.poll.options[winner(state.poll.votes)]
  const urls = [...new Set(option.items.map((it) => safeHref(it.pageUrl)).filter(Boolean))]
  try {
    await Promise.all(urls.map((url, i) => chrome.tabs.create({ url, active: i === 0 })))
    say(urls.length > 1 ? `Opened ${urls.length} shop pages. Pick your size on each before you pay.` : 'Opened the shop page.')
  } catch { say('The shop pages could not be opened.', true) }
}

function showTab(name) {
  $('tabRack').setAttribute('aria-selected', String(name === 'rack')); $('tabLooks').setAttribute('aria-selected', String(name === 'looks'))
  $('rackView').hidden = name !== 'rack'; $('looksView').hidden = name !== 'looks'
  if (name === 'looks') refreshPoll()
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
  const look = { key: last.key, at: Date.now(), items: items.map(({ id, title, shop, price, pageUrl, imageUrl, sizes, sizeGuide }) => ({ id, title, shop, price, pageUrl, imageUrl, sizes, sizeGuide })), blob: person, preview: Boolean(last.mock) }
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

// ---------- sharing: a link anyone can open, for real try-ons only ----------
async function copy(url) {
  try { await navigator.clipboard.writeText(url); return true } catch { return false }
}
async function shareLook(look) {
  try {
    const link = look.share || await createShare(look.key, look.items.map(({ title, shop, price, pageUrl }) => ({ title, shop, price, pageUrl })))
    if (!look.share) { await store.saveLook({ ...look, share: link }); await loadLooks() }
    say(await copy(link.url) ? 'Link copied. Anyone with it can see this look until you stop sharing.' : `Share this link: ${link.url}`)
  } catch (e) { say(e?.message || 'That look could not be shared. Try again.', true) }
}
async function stopSharing(look) {
  try {
    await deleteShare(look.share.id)
    const { share, ...rest } = look
    await store.saveLook(rest); await loadLooks(); say('The link no longer works.')
  } catch (e) { say(e?.message || 'Sharing could not be stopped. Try again.', true) }
}
async function removeLook(look) {
  try {
    if (look.share) await deleteShare(look.share.id)
    await store.deleteLook(look.key); await loadLooks()
  } catch (e) { say(e?.message || 'That look could not be deleted. Try again.', true) }
}

// ---------- asking friends: one link, they pick a look ----------
async function setPoll(poll) { state = { ...state, poll }; await store.setState({ poll }); renderPoll() }

async function askFriends() {
  const side = state.compareKeys.map((k) => state.looks.find((l) => l.key === k)).filter(Boolean)
  try {
    const options = side.map((l) => ({ key: l.key, items: l.items.map(({ title, shop, price, pageUrl }) => ({ title, shop, price, pageUrl })) }))
    const { id, url } = await createPoll(options)
    if (state.poll) await deletePoll(state.poll.id).catch(() => {})   // one open poll at a time; an old one may already be gone
    // the pieces travel with the poll, so "Buy the winner" still works if a look is deleted later
    await setPoll({ id, url, options: side.map((l) => ({ key: l.key, title: l.items.map((x) => x.title).join(' and '), items: l.items.map(({ title, shop, price, pageUrl, sizes }) => ({ title, shop, price, pageUrl, sizes })) })), votes: side.map(() => 0) })
    say(await copy(url) ? 'Poll link copied. Send it to friends; their picks show up here.' : `Send this link to friends: ${url}`)
  } catch (e) { say(e?.message || 'The poll could not be made. Try again.', true) }
}

async function refreshPoll() {
  if (!state.poll) return
  try { const t = await pollTally(state.poll.id); await setPoll({ ...state.poll, votes: t.votes }) }
  catch (e) { if (e?.code === 'NOT_FOUND') await setPoll(null) }   // offline: keep the last counts
}

async function closePoll() {
  try { await deletePoll(state.poll.id); await setPoll(null); say('The poll is closed and its link no longer works.') }
  catch (e) { say(e?.message || 'The poll could not be closed. Try again.', true) }
}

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
  const s = await store.getState(['rack', 'compare', 'outfit', 'consent', 'mySize', 'poll'])
  state = { ...state, rack: s.rack || [], compare: s.compare || [], outfit: s.outfit || [], consent: Boolean(s.consent), mySize: s.mySize || '', poll: s.poll || null, photo: (await store.loadPhoto()) || null }
  renderRack(); await loadLooks()
  $('tabRack').onclick = () => showTab('rack'); $('tabLooks').onclick = () => showTab('looks')
  $('askFriends').onclick = askFriends
  $('mirror').onclick = () => chrome.tabs.create({ url: 'mirror.html' })
  $('pollCopy').onclick = async () => say(await copy(state.poll.url) ? 'Poll link copied.' : `Poll link: ${state.poll.url}`)
  $('pollClose').onclick = closePoll
  $('buyGo').onclick = buyWinner
  setInterval(() => { if (!$('looksView').hidden && !document.hidden) refreshPoll() }, POLL_REFRESH_MS)
  $('compareClose').onclick = () => { state = { ...state, compareKeys: [] }; renderLooks() }
  $('mySize').oninput = async (e) => {
    state = { ...state, mySize: e.target.value.trim().slice(0, 12) }
    await store.setState({ mySize: state.mySize }); renderRack()
  }
  $('mySize').onchange = () => renderLooks()   // also re-checks the winner's sizes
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
