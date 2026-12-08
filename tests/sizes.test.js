import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sizesFromShopify, sizesFromJsonLd, isSizeGuideText, sizeNote, safeHref } from '../extension/src/sizes.js'

test('sizesFromShopify reads the size option and merges colours of one size', () => {
  const product = {
    options: [{ name: 'Color' }, { name: 'Size' }],
    variants: [
      { option1: 'Blue', option2: 'S', available: false }, { option1: 'Red', option2: 'S', available: true },
      { option1: 'Blue', option2: 'M', available: false }, { option1: 'Blue', option2: 'L', available: true },
    ],
  }
  assert.deepEqual(sizesFromShopify(product), [{ size: 'S', available: true }, { size: 'M', available: false }, { size: 'L', available: true }])
  assert.deepEqual(sizesFromShopify({ options: ['Colour'], variants: [{ option1: 'Blue', available: true }] }), [])
  assert.deepEqual(sizesFromShopify({ options: ['Size'], variants: [{ option1: 'XS', available: true }] }), [{ size: 'XS', available: true }])
  assert.deepEqual(sizesFromShopify(null), [])
})

test('sizesFromJsonLd reads ProductGroup variants and their stock', () => {
  const ld = [{ '@type': 'ProductGroup', name: 'Tee', hasVariant: [
    { '@type': 'Product', size: 'S', offers: { availability: 'https://schema.org/InStock' } },
    { '@type': 'Product', size: { name: 'M' }, offers: { availability: 'https://schema.org/OutOfStock' } },
  ] }]
  assert.deepEqual(sizesFromJsonLd(ld), [{ size: 'S', available: true }, { size: 'M', available: false }])
  assert.deepEqual(sizesFromJsonLd([{ '@type': 'Product', name: 'Tee' }]), [])
})

test('isSizeGuideText spots size guide links in several languages', () => {
  for (const t of ['Size guide', 'SIZE CHART', 'Sizing', 'Guide des tailles', 'Таблица размеров', 'Find your fit']) assert.equal(isSizeGuideText(t), true, t)
  for (const t of ['Size', 'Add to bag', 'Shipping and returns', `Size guide ${'x'.repeat(60)}`]) assert.equal(isSizeGuideText(t), false, t)
})

test('sizeNote says whether your size is in stock', () => {
  const sizes = [{ size: 'S', available: true }, { size: 'M', available: false }, { size: 'L', available: true }]
  assert.equal(sizeNote(sizes, 's'), 'Your size S is in stock')
  assert.equal(sizeNote(sizes, 'M'), 'M is sold out · S, L in stock')
  assert.equal(sizeNote(sizes, 'XXL'), 'No XXL here · S, L in stock')
  assert.equal(sizeNote(sizes, ''), 'In stock: S, L')
  assert.equal(sizeNote([{ size: 'S', available: false }], 'S'), 'S is sold out · nothing else in stock')
  assert.equal(sizeNote([{ size: 'M / 38', available: true }], 'm'), 'Your size M / 38 is in stock')
  assert.equal(sizeNote([], 'M'), '')
})

test('safeHref only lets web links through', () => {
  assert.equal(safeHref('https://shop.com/size'), 'https://shop.com/size')
  assert.equal(safeHref('javascript:alert(1)'), '')
  assert.equal(safeHref('data:text/html,x'), '')
  assert.equal(safeHref(''), '')
})

test('sizeVerdict counts the pieces of a look that are not in your size', async () => {
  const { sizeVerdict } = await import('../extension/src/sizes.js')
  const ok = { sizes: [{ size: 'M', available: true }] }, gone = { sizes: [{ size: 'M', available: false }] }
  const missing = { sizes: [{ size: 'S', available: true }] }, unknown = { sizes: [] }
  assert.equal(sizeVerdict([ok, gone, missing], 'M'), '2 of 3 pieces not in your size')
  assert.equal(sizeVerdict([ok, gone], 'm'), '1 of 2 pieces not in your size')
  assert.equal(sizeVerdict([gone], 'M'), 'Not in your size')
  assert.equal(sizeVerdict([ok, ok], 'M'), 'All in your size')
  assert.equal(sizeVerdict([ok, unknown], 'M'), '')          // cannot vouch for a piece with no size data
  assert.equal(sizeVerdict([ok, gone, unknown], 'M'), '1 of 3 pieces not in your size')
  assert.equal(sizeVerdict([gone], ''), '')
})
