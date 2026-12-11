// Photos and finished try-ons stay on this computer, in IndexedDB. Small state lives in chrome.storage.
const DB = 'fitting-room', VERSION = 1

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      db.createObjectStore('photo')
      db.createObjectStore('looks', { keyPath: 'key' }).createIndex('at', 'at')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function tx(store, mode, fn) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode), s = t.objectStore(store)
    const req = fn(s)
    t.oncomplete = () => { db.close(); resolve(req?.result) }
    t.onerror = () => { db.close(); reject(t.error) }
  })
}

export const savePhoto = (blob) => tx('photo', 'readwrite', (s) => s.put(blob, 'me'))
export const loadPhoto = () => tx('photo', 'readonly', (s) => s.get('me'))
export const deletePhoto = () => tx('photo', 'readwrite', (s) => s.delete('me'))

// the picture the mirror had dressed, kept so a reload picks the same try-on up again without paying twice
export const saveMirrorPicture = (picture) => tx('photo', 'readwrite', (s) => s.put(picture, 'mirror'))
export const loadMirrorPicture = () => tx('photo', 'readonly', (s) => s.get('mirror'))
export const deleteMirrorPicture = () => tx('photo', 'readwrite', (s) => s.delete('mirror'))

/** look: { key, at, items: [{ id, title, shop, price, pageUrl, imageUrl, sizes, sizeGuide }], blob, preview, share?: { id, url } } */
export const saveLook = (look) => tx('looks', 'readwrite', (s) => s.put(look))
export const deleteLook = (key) => tx('looks', 'readwrite', (s) => s.delete(key))
export async function allLooks() {
  const looks = await tx('looks', 'readonly', (s) => s.getAll())
  return (looks || []).sort((a, b) => b.at - a.at)
}

export const getState = (keys) => chrome.storage.local.get(keys)
export const setState = (patch) => chrome.storage.local.set(patch)
