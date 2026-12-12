// The live mirror. Pictures of the front and both sides are dressed by the try-on API; the clothes are then cut
// out of the results and bent over the moving body, frame by frame, on this computer.
import { loadBody } from './mirror/body.js'
import { makeStage, grid } from './mirror/draw.js'
import { bind, bend, blend, swing, steady, turn, facesCamera, fillHips, torsoLength } from './mirror/skin.js'
import { keepNewPiece, fabric } from './mirror/cloth.js'
import { CAMERA, cameraFromHost } from './mirror/camera.js'
import { fetchGarment } from './images.js'
import { uploadImage, startTryon, resultImage } from './api.js'
import * as store from './store.js'

const $ = (id) => document.getElementById(id)
const COUNTDOWN_S = 5
const PARTS_WIDTH = 384
const EDGE_ROOM = 0.06         // the grid reaches this far past the piece
const PICTURE_LASTS_MS = 3 * 3600_000   // clothes and light change, so an old picture is taken again
const HAND_REACH = 0.28        // of a torso length
const FADE = 0.15
const GUIDE = { head: [0.15, 0.5], offCentre: 0.12, shoulders: [0.25, 0.6] }
const SIDE_TURN = 0.4          // sine of the turn the side pictures are taken at
const SIDE_WAIT_MS = 7000
const SIDE_HOLD_MS = 400
const SAME_SHAPE = 0.01
const HANGER = '<svg viewBox="0 0 84 34" aria-hidden="true"><path d="M42 18v-4c5-1 6-9 0-9-4 0-5 3-5 5M42 18 8 33h68Z"/></svg>'
const video = $('camera')

let body, stage, rack = [], me = null, worn = null, wornId = null, busy = false
let pose = null, opacity = 0
const small = document.createElement('canvas')
const dressed = new Map()      // garments already fitted to the current picture

const say = (text) => { $('status').textContent = text }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function hands(p) {
  const r = torsoLength(p) * HAND_REACH
  return [[15, 17, 19], [16, 18, 20]].map((ids) => [...[0, 1].map((k) => ids.reduce((s, i) => s + p[i][k], 0) / ids.length), r])
}

function tick() {
  const at = performance.now(), w = video.videoWidth, h = video.videoHeight
  stage.resize(w, h)
  const seen = body.livePose(video, at)
  pose = seen && steady(pose, seen, torsoLength(seen))
  stage.drawCamera(video)
  $('guide').toggleAttribute('hidden', Boolean(worn))
  if (!worn) $('guide').classList.toggle('fits', fitsGuide(pose, w, h))
  if (worn) {
    const height = Math.round(PARTS_WIDTH * h / w)
    if (small.height !== height) { small.width = PARTS_WIDTH; small.height = height }
    small.getContext('2d').drawImage(video, 0, 0, small.width, small.height)
    stage.setBodyParts(body.liveParts(small, at))
    const live = pose && fillHips(pose, worn[0].pose)
    const shown = live ? blend(worn, turn(live)) : []
    const shows = live && shown.some(([view]) => facesCamera(view.pose, live))
    opacity = Math.min(1, Math.max(0, opacity + (shows ? FADE : -FADE)))
    $('hint').hidden = Boolean(shows)
    for (const view of worn) if (!shows || !shown.some(([v]) => v === view)) view.hang = null
    if (opacity > 0) for (const [view, strength] of shown) {
      view.hang = swing(view.hang, bend(view, live), view.loose, torsoLength(live))
      stage.drawGarment(view.drawn, view.hang.at, hands(live), opacity * strength)
    }
  } else $('hint').hidden = true
  video.requestVideoFrameCallback(tick)
}

async function snap() {
  const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight), then = pose
  canvas.getContext('2d').drawImage(video, 0, 0)
  return { blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 }), pose: then, width: canvas.width, height: canvas.height }
}

// waits for the shopper to turn far enough and hold it; gives up quietly, the mirror works from the front alone
async function snapTurned(side, words) {
  say(words)
  const until = Date.now() + SIDE_WAIT_MS
  let since = 0
  while (Date.now() < until) {
    await wait(60)
    if (!pose || turn(pose) * side < SIDE_TURN) { since = 0; continue }
    since ||= Date.now()
    if (Date.now() - since >= SIDE_HOLD_MS) return snap()
  }
  return null
}

async function takePictures() {
  say('Face the camera, arms a little away from your sides')
  for (let s = COUNTDOWN_S; s > 0; s--) { $('count').textContent = s; await wait(1000) }
  $('count').textContent = ''
  if (!pose) throw new Error('Nobody in the picture. Sit so your head and shoulders show.')
  const front = await snap()
  const left = await snapTurned(1, 'Now turn a little to your left and hold it')
  const right = await snapTurned(-1, 'And a little to your right')
  return { front, sides: [left, right].filter(Boolean), at: Date.now() }
}

// the box around the clothes in the dressed picture, with room for the mask's soft edge
function clothesBox({ data, width, height }, w, h) {
  let x0 = width, y0 = height, x1 = 0, y1 = 0
  for (let i = 0; i < width * height; i++) if (data[i * 4]) {
    const x = i % width, y = Math.floor(i / width)
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
  }
  if (x1 <= x0 || y1 <= y0) throw new Error('The try-on came back, but the piece could not be found on it. Try a new picture.')
  const sx = w / width, sy = h / height
  const room = EDGE_ROOM * w
  return { x: x0 * sx - room, y: y0 * sy - room, w: (x1 - x0) * sx + 2 * room, h: (y1 - y0) * sy + 2 * room }
}

// The joints come from the camera picture, not the dressed one: a detector that misjudges this body misjudges it
// the same way live, so its error cancels out. That only holds while the try-on keeps the picture's shape.
function jointsOn(bitmap, shot) {
  const sx = bitmap.width / shot.width, sy = bitmap.height / shot.height
  return Math.abs(sx / sy - 1) < SAME_SHAPE ? shot.pose.map(([x, y, v, z]) => [x * sx, y * sy, v, z * sx]) : null
}

async function dress(item) {
  if (!me) { me = await takePictures(); await store.saveMirrorPicture(me) }
  say('')
  const garment = await fetchGarment(item.imageUrl), { sides } = me
  const views = [await dressShot(item, garment, me.front)]
  await store.saveLook({ key: views[0].key, at: Date.now(), items: [item], blob: views[0].blob, preview: false })
  // the sides follow on their own; the front can be worn meanwhile
  for (const shot of sides) {
    dressShot(item, garment, shot).then((view) => {
      if (!dressed.has(item.id) || dressed.get(item.id) !== views) return stage.unload(view.drawn)
      views.push(view); views.sort((a, b) => a.turn - b.turn)
    }, () => say('One side did not come out. The front still works.'))
  }
  return views
}

async function dressShot(item, garment, shot) {
  const [p, g] = await Promise.all([uploadImage(shot.blob), uploadImage(garment)])
  const done = await startTryon({ personImageId: p.id, garmentImageId: g.id, personKey: p.key, garmentKey: g.key, title: item.title })
  if (done.mock) throw new Error('The server has no try-on key, so the mirror cannot dress you.')
  const blob = await resultImage(done.key)
  const bitmap = await createImageBitmap(blob)
  const found = body.still(bitmap)
  const aligned = jointsOn(bitmap, shot), joints = aligned || found.pose
  if (!joints) throw new Error('The try-on came back without a clear body. Try a new picture.')
  const before = aligned ? await createImageBitmap(shot.blob) : null
  const parts = before ? keepNewPiece(found.parts, before, bitmap) : found.parts
  const points = grid(clothesBox(parts, bitmap.width, bitmap.height))
  const drawn = stage.load({ bitmap, parts, before, points, cloth: fabric(bitmap, parts) })
  return { key: done.key, blob, drawn, turn: turn(joints), hang: null, ...bind(points, joints) }
}

// a try-on takes a minute or two: the clock shows it is still working
async function withClock(item, work) {
  const started = Date.now()
  const show = () => {
    const s = Math.floor((Date.now() - started) / 1000)
    $('waitTime').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
    $('wait').hidden = Boolean($('count').textContent)
  }
  $('waitText').textContent = `Clothsy is putting ${item.title} on you. It takes one to two minutes.`
  const timer = setInterval(show, 250)
  try { return await work() } finally { clearInterval(timer); $('wait').hidden = true }
}

async function pick(item) {
  if (busy) return
  if (wornId === item.id) { worn = null; wornId = null; $('note').hidden = true; say(''); return renderRail() }
  busy = true; renderRail()
  try {
    if (!dressed.has(item.id)) dressed.set(item.id, await withClock(item, () => dress(item)))
    worn = dressed.get(item.id); wornId = item.id; opacity = 0
    $('note').hidden = false; $('repose').hidden = false
    say(item.title)
  } catch (e) {
    if (/PHOTO_REJECTED/.test(e.code)) { me = null; await store.deleteMirrorPicture() }
    say(e.message)
  } finally { busy = false; renderRail() }
}

function renderRail() {
  $('rail').replaceChildren(...rack.map((item) => {
    const b = document.createElement('button'), img = document.createElement('img')
    b.type = 'button'; b.innerHTML = HANGER; b.title = item.title
    b.disabled = busy || !body; b.setAttribute('aria-pressed', String(item.id === wornId))
    img.src = item.imageUrl; img.alt = item.title
    b.append(img); b.onclick = () => pick(item)
    return b
  }))
  if (rack.length) return
  const p = document.createElement('p')
  p.textContent = 'The rail is empty. Open any shop, rest the pointer on a photo and press Try on.'
  $('rail').append(p)
}

const CAMERA_ERRORS = {
  NotAllowedError: 'The camera is blocked. Allow it next to the address bar, and for this browser in System Settings under Privacy, then try again.',
  NotFoundError: 'No camera found on this computer.',
  NotReadableError: 'Another app is using the camera. Close it and try again.',
}

async function open() {
  if (!$('consent').checked) return $('consent').focus()
  $('open').disabled = true; $('open').textContent = 'Getting the mirror ready'
  try {
    video.srcObject = inShop ? await cameraFromHost() : await navigator.mediaDevices.getUserMedia(CAMERA)
    await video.play()
    stage ||= makeStage($('glass'))
    body ||= await loadBody()
    $('start').hidden = true
    renderRail(); say(rack.length ? 'Pick a piece from the rail' : '')
    video.requestVideoFrameCallback(tick)
    const asked = inShop && rack.find((x) => x.id === inShop.itemId)
    if (asked) pick(asked)
  } catch (e) {
    if (inShop && e.name === 'NotAllowedError') { askForCamera(); return say('Chrome asks for the camera once, in the tab that just opened') }
    $('open').disabled = false; $('open').textContent = CAMERA_ERRORS[e.name] ? 'Try the camera again' : 'Try again'
    say(CAMERA_ERRORS[e.name] || e.message)
  }
}

// asked once: the tab that asks closes itself after Allow and this mirror starts without another click
function askForCamera() {
  $('open').textContent = 'Waiting for the camera'
  chrome.storage.onChanged.addListener(function started(changes, area) {
    if (area !== 'session' || !changes.cameraAllowed?.newValue) return
    chrome.storage.onChanged.removeListener(started)
    open()
  })
  chrome.runtime.connect({ name: 'ask' }).postMessage({ type: 'ask-camera' })
}

// the outline shows where to sit, as in a video call: head in the oval, shoulders on the lines
function fitsGuide(p, w, h) {
  if (!p) return false
  const [nose, left, right] = [0, 11, 12].map((i) => p[i])
  const centre = (left[0] + right[0]) / 2 / w, shoulders = Math.abs(left[0] - right[0]) / w
  return nose[1] / h > GUIDE.head[0] && nose[1] / h < GUIDE.head[1] && Math.abs(centre - 0.5) < GUIDE.offCentre && shoulders > GUIDE.shoulders[0] && shoulders < GUIDE.shoulders[1]
}

const showFault = (text) => { $('fault').textContent = text; $('fault').hidden = false }
addEventListener('error', (e) => showFault(e.message))
addEventListener('unhandledrejection', (e) => showFault(e.reason?.message || 'The mirror stopped. Close it and press Try on again.'))

// a mirror inside a shop page must show the ticket the extension handed out, or any site could frame it and
// spend the shopper's credits
async function shopTicket() {
  if (window === window.top) return null
  const { mirrorTicket } = await chrome.storage.session.get('mirrorTicket')
  await chrome.storage.session.remove('mirrorTicket')
  if (!mirrorTicket || mirrorTicket.id !== new URLSearchParams(location.search).get('ticket')) { $('start').hidden = true; throw new Error('This mirror has expired. Close it and press Try on again.') }
  return mirrorTicket
}
const inShop = await shopTicket()
document.body.classList.toggle('inshop', Boolean(inShop))

const saved = await store.getState(['rack', 'consent'])
const kept = await store.loadMirrorPicture()
me = kept?.front && Date.now() - kept.at < PICTURE_LASTS_MS ? kept : null
$('repose').hidden = !me
rack = saved.rack || []
$('consent').checked = Boolean(saved.consent)
$('consent').onchange = (e) => store.setState({ consent: e.target.checked })
$('open').onclick = open
$('repose').onclick = () => { if (busy) return; store.deleteMirrorPicture(); me = null; worn = null; wornId = null; for (const views of dressed.values()) for (const view of views) stage.unload(view.drawn); dressed.clear(); $('note').hidden = true; $('repose').hidden = true; renderRail(); say('Pick a piece and the mirror takes a new picture') }
chrome.storage.onChanged.addListener((changes) => { if (changes.rack) { rack = changes.rack.newValue || []; renderRail() } })
renderRail()
if (inShop && saved.consent) open()
