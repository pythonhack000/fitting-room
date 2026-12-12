export const CAMERA = { video: { width: { ideal: 1280 }, height: { ideal: 720 } } }

/** The camera as a stream, for a mirror inside a shop page. Rejects with the camera's own error name. */
export async function cameraFromHost() {
  await new Promise((done, fail) => {
    const port = chrome.runtime.connect({ name: 'ask' })
    port.onMessage.addListener((answer) => (answer.ok ? done() : fail(new Error('The camera did not start.'))))
    port.onDisconnect.addListener(() => fail(new Error('The camera did not start.')))
    port.postMessage({ type: 'camera-host' })
  })
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: 'mirror-camera' }), link = new RTCPeerConnection()
    const fail = (name) => { link.close(); reject(Object.assign(new Error('The camera did not answer.'), { name })) }
    link.ontrack = (e) => resolve(e.streams[0])
    link.onicecandidate = (e) => { if (e.candidate) port.postMessage({ candidate: e.candidate.toJSON() }) }
    port.onDisconnect.addListener(() => fail('Error'))
    port.onMessage.addListener(async (msg) => {
      if (msg.error) return fail(msg.error)
      if (msg.offer) {
        await link.setRemoteDescription(msg.offer)
        await link.setLocalDescription()
        port.postMessage({ answer: link.localDescription.toJSON() })
      }
      if (msg.candidate) await link.addIceCandidate(msg.candidate)
    })
  })
}
