import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, torsoAffine, facesCamera, bind, bend, steady } from '../extension/src/mirror/skin.js'

// a person facing the camera: their left shoulder is on the right of the picture
const JOINTS = { 11: [300, 100], 12: [200, 100], 13: [340, 180], 14: [160, 180], 15: [350, 260], 16: [150, 260], 23: [280, 300], 24: [220, 300] }
const pose = Array.from({ length: 33 }, (_, i) => (JOINTS[i] ? [...JOINTS[i], 1] : [0, 0, 0]))
const move = (fn) => pose.map(([x, y, v]) => [...fn(x, y), v])
const near = (a, b, msg) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${msg}: ${a} vs ${b}`))

test('the torso map carries shoulders and hips to the new pose', () => {
  const live = move((x, y) => [x * 1.5 + 40, y * 1.5 - 10])
  near(apply(torsoAffine(pose, live), [300, 100]), [490, 140], 'shoulder')
  near(apply(torsoAffine(pose, live), [250, 300]), [415, 440], 'mid hips')
})

test('a garment stays put when the body does, and follows a step sideways exactly', () => {
  const points = [[250, 200], [340, 180], [150, 255], [250, 95]]
  bend(bind(points, pose), pose).forEach((p, i) => near(p, points[i], 'still'))
  bend(bind(points, pose), move((x, y) => [x + 30, y + 5])).forEach((p, i) => near(p, [points[i][0] + 30, points[i][1] + 5], 'step'))
})

test('a raised forearm takes the sleeve with it and leaves the chest alone', () => {
  const live = pose.map((p, i) => (i === 15 ? [350, 60, 1] : p))
  const [cuff, chest] = bend(bind([[350, 258], [250, 180]], pose), live)
  assert.ok(Math.hypot(cuff[0] - 350, cuff[1] - 60) < 20, `cuff at ${cuff}`)
  assert.ok(Math.hypot(chest[0] - 250, chest[1] - 180) < 1, `chest at ${chest}`)
})

test('the garment hides when the body turns its back or goes edge-on', () => {
  assert.equal(facesCamera(pose, pose), true)
  assert.equal(facesCamera(pose, move((x, y) => [500 - x, y])), false)
  assert.equal(facesCamera(pose, move((x, y) => [250 + (x - 250) * 0.1, y])), false)
})

test('steadying damps jitter and lets real movement through', () => {
  const at = (x) => [[x, 0, 1]]
  assert.ok(steady(at(0), at(1), 200)[0][0] < 0.5)
  assert.equal(steady(at(0), at(80), 200)[0][0], 80)
})
