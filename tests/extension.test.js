import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parsePrice, formatPrice, productFromJsonLd, scoreImage, bestFromSrcset, garmentFor } from '../extension/src/detect.js'
import { addItem, removeItem, toggle, shopsIn, outfitSteps, totalPrice, RACK_MAX } from '../extension/src/rack.js'

test('parsePrice reads common shop formats', () => {
  assert.deepEqual(parsePrice('$49.99'), { amount: 49.99, currency: 'USD' })
  assert.deepEqual(parsePrice('1.299,00 €'), { amount: 1299, currency: 'EUR' })
  assert.deepEqual(parsePrice('2,499', 'INR'), { amount: 2499, currency: 'INR' })
  assert.deepEqual(parsePrice(59, 'GBP'), { amount: 59, currency: 'GBP' })
  assert.equal(parsePrice('free'), null)
  assert.equal(parsePrice(null), null)
})

test('formatPrice keeps cents only when there are any', () => {
  assert.equal(formatPrice({ amount: 49.9, currency: 'USD' }), '49.90 USD')
  assert.equal(formatPrice({ amount: 1299, currency: 'EUR' }), '1,299 EUR')
  assert.equal(formatPrice(null), '')
})

test('productFromJsonLd finds a Product inside @graph with an offers list', () => {
  const ld = [{ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebPage' }, { '@type': ['Product'], name: ' Linen shirt ', image: [{ url: 'https://shop/a.jpg' }], offers: [{ '@type': 'Offer', price: '39.00', priceCurrency: 'EUR' }] }] }]
  assert.deepEqual(productFromJsonLd(ld), { title: 'Linen shirt', image: 'https://shop/a.jpg', price: { amount: 39, currency: 'EUR' } })
  assert.equal(productFromJsonLd([{ '@type': 'Organization' }]), null)
  assert.equal(productFromJsonLd([null, 'x']), null)
})

test('productFromJsonLd reads AggregateOffer low prices', () => {
  const p = productFromJsonLd({ '@type': 'Product', name: 'Coat', image: 'https://s/c.jpg', offers: { '@type': 'AggregateOffer', lowPrice: 120, priceCurrency: 'USD' } })
  assert.deepEqual(p.price, { amount: 120, currency: 'USD' })
})

test('scoreImage prefers big portrait photos and ignores logos and icons', () => {
  const product = scoreImage({ width: 600, height: 800, src: 'https://shop/p/jacket.jpg' })
  const wide = scoreImage({ width: 1600, height: 500, src: 'https://shop/hero.jpg' })
  assert.ok(product > 0 && product > wide)
  assert.equal(scoreImage({ width: 100, height: 120, src: 'https://shop/thumb.jpg' }), 0)
  assert.equal(scoreImage({ width: 600, height: 600, src: 'https://shop/logo.png' }), 0)
  assert.equal(scoreImage({ width: 600, height: 800, src: 'data:image/png;base64,xx' }), 0)
})

test('bestFromSrcset picks the widest candidate', () => {
  assert.equal(bestFromSrcset('a.jpg 300w, b.jpg 1200w, c.jpg 800w', 'x.jpg'), 'b.jpg')
  assert.equal(bestFromSrcset('', 'x.jpg'), 'x.jpg')
})

test('garmentFor names the main photo from Product data and other photos from alt text', () => {
  const page = { url: 'https://www.shop.com/p/1', host: 'www.shop.com', title: 'Shop', imageCount: 6, product: { title: 'Wool coat', image: 'https://cdn.shop.com/coat_800x.jpg', price: { amount: 200, currency: 'EUR' } } }
  const main = garmentFor({ imageUrl: 'https://cdn.shop.com/coat.jpg', alt: '', page })
  assert.equal(main.title, 'Wool coat'); assert.deepEqual(main.price, { amount: 200, currency: 'EUR' }); assert.equal(main.shop, 'shop.com')
  const other = garmentFor({ imageUrl: 'https://cdn.shop.com/scarf.jpg', alt: 'Red scarf', page })
  assert.equal(other.title, 'Red scarf'); assert.equal(other.price, null)
})

test('addItem dedupes by photo, puts the newest first and caps the rack', () => {
  let rack = []
  for (let i = 0; i < RACK_MAX + 5; i++) rack = addItem(rack, { imageUrl: `u${i}`, title: 't' }, i)
  assert.equal(rack.length, RACK_MAX); assert.equal(rack[0].id, `u${RACK_MAX + 4}`)
  const before = rack
  rack = addItem(rack, { imageUrl: 'u10', title: 'again' }, 99)
  assert.equal(rack[0].title, 'again'); assert.equal(rack.filter((x) => x.id === 'u10').length, 1)
  assert.notEqual(before, rack)
  assert.equal(removeItem(rack, 'u10').some((x) => x.id === 'u10'), false)
})

test('toggle keeps pick order and respects the cap', () => {
  assert.deepEqual(toggle(['a'], 'b', 2), ['a', 'b'])
  assert.deepEqual(toggle(['a', 'b'], 'c', 2), ['a', 'b'])
  assert.deepEqual(toggle(['a', 'b'], 'a', 2), ['b'])
})

test('shopsIn and totalPrice describe a cross-store outfit', () => {
  const rack = [{ id: 'a', shop: 'zara.com', price: { amount: 30, currency: 'EUR' } }, { id: 'b', shop: 'hm.com', price: { amount: 19.99, currency: 'EUR' } }, { id: 'c', shop: 'hm.com', price: { amount: 10, currency: 'USD' } }]
  assert.deepEqual(shopsIn(rack, ['a', 'b', 'c']), ['zara.com', 'hm.com'])
  assert.deepEqual(totalPrice([rack[0], rack[1]]), { amount: 49.99, currency: 'EUR' })
  assert.equal(totalPrice([rack[0], rack[2]]), null)
  assert.equal(totalPrice([rack[0], { id: 'd' }]), null)
})

test('outfitSteps chains every garment on the previous result', () => {
  const steps = outfitSteps('P', ['g1', 'g2', 'g3'])
  assert.deepEqual(steps.map((s) => s.onTopOf), ['photo', 'previous', 'previous'])
  assert.equal(steps[0].personKey, 'P'); assert.equal(steps[2].garmentKey, 'g3')
})

test('junk alt texts are recognised', async () => {
  const { isJunkAlt, altNamesProduct } = await import('../extension/src/detect.js')
  for (const a of ['Oatmeal-Boucle-Oversized-Fit-Fleece-Jacket', 'IMG_2231.jpg', 'image 2', '', '  ', 'product 3']) assert.equal(isJunkAlt(a), true, a)
  for (const a of ['Red overshirt', 'Gloss Puffer - image 2 of 5 in berry'].slice(0, 1)) assert.equal(isJunkAlt(a), false, a)
  assert.equal(altNamesProduct('Gloss Puffer - image 2', 'Gloss Puffer'), true)
  assert.equal(altNamesProduct('Wool scarf in red', 'Gloss Puffer'), false)
})

test('gallery photos of the page product get its name and price; other products keep their own', () => {
  const page = { url: 'https://ov.com/p', host: 'www.ov.com', title: 'OV', imageCount: 8, product: { title: 'Gloss Puffer', image: 'https://ov.com/a.jpg', price: { amount: 198, currency: 'USD' } } }
  assert.deepEqual(garmentFor({ imageUrl: 'https://ov.com/b.jpg', alt: 'Gloss Puffer - image 2', page }).price, { amount: 198, currency: 'USD' })
  const file = garmentFor({ imageUrl: 'https://ov.com/c.jpg', alt: 'Gloss-Puffer-Berry-Front-View', page })
  assert.equal(file.title, 'Gloss Puffer')
  const other = garmentFor({ imageUrl: 'https://ov.com/d.jpg', alt: 'Wool scarf in red', page })
  assert.equal(other.title, 'Wool scarf in red'); assert.equal(other.price, null)
})

test('sizes and the size guide belong to the page product only', () => {
  const sizes = [{ size: 'M', available: true }]
  const page = { url: 'https://s.com/p', host: 's.com', title: 'S', imageCount: 5, sizeGuide: 'https://s.com/sizes', product: { title: 'Wool coat', image: 'https://s.com/a.jpg', price: null, sizes } }
  const main = garmentFor({ imageUrl: 'https://s.com/a.jpg', alt: '', page })
  assert.deepEqual(main.sizes, sizes); assert.equal(main.sizeGuide, 'https://s.com/sizes')
  const other = garmentFor({ imageUrl: 'https://s.com/b.jpg', alt: 'Red scarf', page })
  assert.deepEqual(other.sizes, []); assert.equal(other.sizeGuide, '')
})

test('winner is the one look with the most votes, never a tie or an empty poll', async () => {
  const { winner } = await import('../extension/src/rack.js')
  assert.equal(winner([1, 3, 0]), 1)
  assert.equal(winner([2, 2]), null)
  assert.equal(winner([0, 0]), null)
  assert.equal(winner([]), null)
  assert.equal(winner(undefined), null)
})
