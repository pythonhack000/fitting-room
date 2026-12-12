// Asks Chrome for the camera once, on a page of the extension's own, because the hidden page that holds the
// camera for shop mirrors cannot show Chrome's question. Then hands the shopper back to the shop.
import { CAMERA } from './mirror/camera.js'

try {
  const stream = await navigator.mediaDevices.getUserMedia(CAMERA)
  stream.getTracks().forEach((t) => t.stop())
  chrome.runtime.connect({ name: 'ask' }).postMessage({ type: 'camera-allowed' })
} catch (e) {
  document.querySelector('h1').textContent = e.name === 'NotAllowedError' ? 'The camera is blocked' : 'The camera did not start'
  document.getElementById('say').textContent = e.name === 'NotAllowedError'
    ? 'Click the camera icon at the right of the address bar, choose Allow, then reload this tab. On a Mac, Chrome also needs the camera in System Settings, Privacy and Security.'
    : `${e.message} Close other apps that use the camera, then reload this tab.`
}
