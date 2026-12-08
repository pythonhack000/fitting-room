// The rack (garments collected across shops) and outfits. Pure and immutable: every call returns new state.

export const RACK_MAX = 40
export const COMPARE_MAX = 4
export const OUTFIT_MAX = 3

export const itemId = (item) => item.imageUrl

/** Adds a garment to the front of the rack; the same photo is kept once, the oldest falls off past the cap. */
export function addItem(rack, item, now) {
  const rest = rack.filter((x) => itemId(x) !== itemId(item))
  return [{ ...item, id: itemId(item), addedAt: now }, ...rest].slice(0, RACK_MAX)
}

export const removeItem = (rack, id) => rack.filter((x) => x.id !== id)

/** Toggles an id in a capped selection, keeping the order it was picked in. */
export function toggle(selection, id, max) {
  if (selection.includes(id)) return selection.filter((x) => x !== id)
  if (selection.length >= max) return selection
  return [...selection, id]
}

/** Shops represented in a selection, for the "from N shops" line. */
export function shopsIn(rack, ids) {
  return [...new Set(ids.map((id) => rack.find((x) => x.id === id)?.shop).filter(Boolean))]
}

/**
 * An outfit is a chain of try-ons: the first garment goes on the shopper's photo, every next garment
 * goes on the previous result. Returns the steps in order with the key each one builds on.
 */
export function outfitSteps(personKey, garmentKeys) {
  return garmentKeys.map((garmentKey, i) => ({ step: i, onTopOf: i === 0 ? 'photo' : 'previous', garmentKey, personKey: i === 0 ? personKey : null }))
}

/** Total price of the picked items when they share a currency, else null. */
export function totalPrice(items) {
  const priced = items.map((x) => x.price).filter(Boolean)
  if (!priced.length || priced.length !== items.length) return null
  const currency = priced[0].currency
  if (priced.some((p) => p.currency !== currency)) return null
  return { amount: Math.round(priced.reduce((s, p) => s + p.amount, 0) * 100) / 100, currency }
}

/** Index of the look friends picked most, or null while nobody voted or the top is a tie. */
export function winner(votes) {
  const v = votes || [], top = Math.max(0, ...v)
  if (!top || v.filter((n) => n === top).length > 1) return null
  return v.indexOf(top)
}
