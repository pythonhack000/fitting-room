// The live mirror. One camera picture is dressed by the try-on API; the clothes are then cut out of the result
// and bent over the moving body, frame by frame, on this computer.
import { loadBody } from './mirror/body.js'
import { makeStage, grid } from './mirror/draw.js'
import { bind, bend, steady, facesCamera, torsoLength } from './mirror/skin.js'
import { fetchGarment } from './images.js'
import { uploadImage, startTryon, resultImage } from './api.js'
import * as store from './store.js'

const $ = (id) => document.getElementById(id)
const COUNTDOWN_S = 5
const PARTS_EVERY = 2          // the body mask is refreshed on every second frame
const PARTS_WIDTH = 320
const HAND_REACH = 0.28        // of a torso length
const FADE = 0.15
const SAME_SHAPE = 0.01
const HANGER = '<svg viewBox="0 0 84 34" aria-hidden="true"><path d="M42 18v-4c5-1 6-9 0-9-4 0-5 3-5 5M42 18 8 33h68Z"/></svg>'
const video = $('camera')

let body, stage, rack = [], me = null, worn = null, wornId = null, busy = false
let pose = null, opacity = 0, frames = 0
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
  if (worn) {
    if (frames++ % PARTS_EVERY === 0) {
      small.width = PARTS_WIDTH; small.height = Math.round(PARTS_WIDTH * h / w)
      small.getContext('2d').drawImage(video, 0, 0, small.width, small.height)
      stage.setBodyParts(body.liveParts(small, at))
    }
    const shows = pose && facesCamera(worn.pose, pose)
    opacity = Math.min(1, Math.max(0, opacity + (shows ? FADE : -FADE)))
    if (pose && opacity > 0) stage.drawGarment(bend(worn, pose), hands(pose), opacity)
  }
  video.requestVideoFrameCallback(tick)
}

async function takePicture() {
  say('Face the camera, arms a little away from your sides')
  for (let s = COUNTDOWN_S; s > 0; s--) { $('count').textContent = s; await wait(1000) }
  $('count').textContent = ''
  if (!pose) throw new Error('Nobody in the picture. Step back so your head and hips both show.')
  const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight)
  canvas.getContext('2d').drawImage(video, 0, 0)
  const then = pose
  return { blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 }), pose: then, width: canvas.width, height: canvas.height }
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
  return { x: (x0 - 2) * sx, y: (y0 - 2) * sy, w: (x1 - x0 + 5) * sx, h: (y1 - y0 + 5) * sy }
}

// The joints come from the camera picture, not the dressed one: a detector that misjudges this body misjudges it
// the same way live, so its error cancels out. That only holds while the try-on keeps the picture's shape.
function jointsOn(bitmap) {
  const sx = bitmap.width / me.width, sy = bitmap.height / me.height
  return Math.abs(sx / sy - 1) < SAME_SHAPE ? me.pose.map(([x, y, v]) => [x * sx, y * sy, v]) : null
}

async function dress(item) {
  if (!me) me = await takePicture()
  say(`Putting on ${item.title}. About half a minute, you can move.`)
  const garment = await fetchGarment(item.imageUrl)
  const [p, g] = await Promise.all([uploadImage(me.blob), uploadImage(garment)])
  const done = await startTryon({ personImageId: p.id, garmentImageId: g.id, personKey: p.key, garmentKey: g.key, title: item.title })
  if (done.mock) throw new Error('The server has no try-on key, so the mirror cannot dress you.')
  const blob = await resultImage(done.key)
  await store.saveLook({ key: done.key, at: Date.now(), items: [item], blob, preview: false })
  const bitmap = await createImageBitmap(blob)
  const found = body.still(bitmap)
  const joints = jointsOn(bitmap) || found.pose
  if (!joints) throw new Error('The try-on came back without a clear body. Try a new picture.')
  const points = grid(clothesBox(found.parts, bitmap.width, bitmap.height))
  return { bitmap, parts: found.parts, ...bind(points, joints) }
}

async function pick(item) {
  if (busy) return
  if (wornId === item.id) { worn = null; wornId = null; $('note').hidden = true; say(''); return renderRail() }
  busy = true; renderRail()
  try {
    if (!dressed.has(item.id)) dressed.set(item.id, await dress(item))
    worn = dressed.get(item.id); wornId = item.id; opacity = 0; frames = 0
    stage.setGarment(worn.bitmap, worn.parts, worn.points)
    $('note').hidden = false; $('repose').hidden = false
    say(item.title)
  } catch (e) {
    if (/PHOTO_REJECTED/.test(e.code)) me = null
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
    video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } } })
    await video.play()
    stage ||= makeStage($('glass'))
    body ||= await loadBody()
    $('start').hidden = true
    renderRail(); say(rack.length ? 'Pick a piece from the rail' : '')
    video.requestVideoFrameCallback(tick)
  } catch (e) {
    $('open').disabled = false; $('open').textContent = CAMERA_ERRORS[e.name] ? 'Try the camera again' : 'Try again'
    say(CAMERA_ERRORS[e.name] || e.message)
  }
}

const saved = await store.getState(['rack', 'consent'])
rack = saved.rack || []
$('consent').checked = Boolean(saved.consent)
$('consent').onchange = (e) => store.setState({ consent: e.target.checked })
$('open').onclick = open
$('repose').onclick = () => { me = null; worn = null; wornId = null; dressed.clear(); $('note').hidden = true; $('repose').hidden = true; renderRail(); say('Pick a piece and the mirror takes a new picture') }
chrome.storage.onChanged.addListener((changes) => { if (changes.rack) { rack = changes.rack.newValue || []; renderRail() } })
renderRail()
