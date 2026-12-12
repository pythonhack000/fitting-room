// Service worker: keeps the rack in storage and opens the fitting room next to the shop.
import { addItem, itemId } from './rack.js'

const MENU_ID = 'fitting-room-try-on'

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: MENU_ID, title: 'Try this on in Fitting Room', contexts: ['image'] })
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {})
})

async function addToRack(item, tryNow) {
  const { rack = [] } = await chrome.storage.local.get('rack')
  const next = addItem(rack, item, Date.now())
  await chrome.storage.local.set({ rack: next, ...(tryNow ? { pending: next[0].id } : {}) })
}

// The side panel may only be opened from a user action; the click on the page counts, but if Chrome
// refuses, a badge on the toolbar icon tells the shopper where the garment went.
async function openPanel(tabId) {
  try { await chrome.sidePanel.open({ tabId }) } catch {
    await chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' }); await chrome.action.setBadgeText({ text: '+1', tabId })
  }
}

let hostStarting = null
async function cameraHost() {
  if (await chrome.offscreen.hasDocument()) return
  hostStarting ??= chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['USER_MEDIA'], justification: 'Camera for the mirror shown next to a product' }).finally(() => { hostStarting = null })
  await hostStarting
}

// one use: lets the mirror opened by this click, and no other frame, run on the shop page
async function mirrorTicket(item) {
  const id = crypto.randomUUID()
  await addToRack(item, false)
  await chrome.storage.session.set({ mirrorTicket: { id, itemId: itemId(item) } })
  return chrome.runtime.getURL(`mirror.html?ticket=${id}`)
}

// Chrome's camera question cannot show on the hidden camera page, so it is asked once in a tab of its own;
// when the shopper allows, that tab closes, the shop tab comes back and its mirror is told to start.
async function askForCamera(shopTab) {
  const tab = await chrome.tabs.create({ url: 'allow-camera.html', active: true })
  await chrome.storage.session.set({ cameraAsk: { tab: tab.id, shopTab } })
  return {}
}
async function cameraAllowed(askTab) {
  const { cameraAsk } = await chrome.storage.session.get('cameraAsk')
  if (!cameraAsk || cameraAsk.tab !== askTab) return {}
  await chrome.storage.session.set({ cameraAsk: null, cameraAllowed: Date.now() })
  if (cameraAsk.shopTab !== undefined) await chrome.tabs.update(cameraAsk.shopTab, { active: true }).catch(() => {})
  await chrome.tabs.remove(askTab).catch(() => {})
  return {}
}

// requests come over a port: some Chrome versions lose replies that onMessage sends later
const handlers = {
  'camera-host': () => cameraHost().then(() => ({ ok: true })),
  'open-mirror': ({ item }) => (item?.imageUrl ? mirrorTicket(item).then((url) => ({ url })) : Promise.reject(new Error('no picture'))),
  'ask-camera': (msg, sender) => askForCamera(sender.tab?.id),
  'camera-allowed': (msg, sender) => cameraAllowed(sender.tab?.id),
}
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ask') return
  port.onMessage.addListener((msg) => {
    const handle = handlers[msg?.type]
    const done = handle ? handle(msg, port.sender) : Promise.reject(new Error('bad request'))
    done.then((answer) => port.postMessage(answer), () => port.postMessage({})).finally(() => port.disconnect())
  })
})

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !info.srcUrl || info.srcUrl.startsWith('data:')) return
  if (tab?.id !== undefined) openPanel(tab.id)
  let shop = ''
  try { shop = new URL(info.pageUrl || tab?.url || '').hostname.replace(/^www\./, '') } catch { /* page without a URL */ }
  addToRack({ imageUrl: info.srcUrl, title: (tab?.title || 'Garment').slice(0, 120), price: null, shop, pageUrl: info.pageUrl || tab?.url || '' }, true)
})

// An unpacked copy (a developer's) reloads itself when its files change and puts the new page script into
// open tabs, so nobody presses reload on chrome://extensions after every edit. Store copies never do this.
const WATCHED = ['manifest.json', 'mirror.html', 'mirror.css', 'panel.html', 'src/background.js', 'src/content.js', 'src/detect.js',
  'src/mirror.js', 'src/panel.js', 'src/store.js', 'src/api.js', 'src/mirror/body.js', 'src/mirror/draw.js', 'src/mirror/skin.js',
  'src/mirror/cloth.js', 'src/mirror/camera.js', 'allow-camera.html', 'src/allow-camera.js']
const unpacked = !('update_url' in chrome.runtime.getManifest())

async function filesStamp() {
  const texts = await Promise.all(WATCHED.map((f) => fetch(chrome.runtime.getURL(f), { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''))))
  const hash = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(texts.join('\0')))
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

if (unpacked) {
  chrome.alarms.create('files', { periodInMinutes: 2 / 60 })
  chrome.alarms.onAlarm.addListener(async ({ name }) => {
    if (name !== 'files') return
    const now = await filesStamp(), { filesStamp: was } = await chrome.storage.session.get('filesStamp')
    if (!was) return chrome.storage.session.set({ filesStamp: now })
    if (now !== was) { await chrome.storage.session.set({ filesStamp: now }); chrome.runtime.reload() }
  })
  chrome.runtime.onInstalled.addListener(async ({ reason }) => {
    if (reason !== 'update') return
    for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })) {
      chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['src/content.js'] }).catch(() => {})
    }
  })
}
