// Holds the camera for mirrors that sit inside shop pages. A shop page may forbid cameras to everything on it,
// so the camera lives here, on the extension's own page, and reaches the mirror over a connection that never
// leaves this computer.
import { CAMERA } from './mirror/camera.js'

const BITRATE = 8_000_000
let stream = null, viewers = 0

async function camera() {
  viewers++
  stream ??= navigator.mediaDevices.getUserMedia(CAMERA)
  try { return await stream } catch (e) { stream = null; throw e }
}
async function release() {
  if (--viewers > 0 || !stream) return
  const open = stream
  stream = null
  ;(await open).getTracks().forEach((t) => t.stop())
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'mirror-camera') return
  const link = new RTCPeerConnection()
  let gone = false
  port.onDisconnect.addListener(() => { gone = true; link.close(); release().catch(() => {}) })
  link.onicecandidate = (e) => { if (e.candidate && !gone) port.postMessage({ candidate: e.candidate.toJSON() }) }
  port.onMessage.addListener(async (msg) => {
    if (msg.answer) await link.setRemoteDescription(msg.answer)
    if (msg.candidate) await link.addIceCandidate(msg.candidate)
  })
  camera().then(async (s) => {
    if (gone) return
    const sender = link.addTrack(s.getVideoTracks()[0], s)
    await link.setLocalDescription()
    const settings = sender.getParameters()
    settings.degradationPreference = 'maintain-resolution'
    settings.encodings[0].maxBitrate = BITRATE
    await sender.setParameters(settings)
    port.postMessage({ offer: link.localDescription.toJSON() })
  }).catch((e) => { if (!gone) port.postMessage({ error: e.name }) })
})
