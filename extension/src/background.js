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

// requests come over a port: some Chrome versions lose replies that onMessage sends later
const handlers = {
  'camera-host': () => cameraHost().then(() => ({ ok: true })),
  'open-mirror': ({ item }) => mirrorTicket(item).then((url) => ({ url })),
}
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ask') return
  port.onMessage.addListener((msg) => {
    const handle = handlers[msg?.type]
    const done = handle && (msg.type === 'camera-host' || msg.item?.imageUrl) ? handle(msg) : Promise.reject(new Error('bad request'))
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
