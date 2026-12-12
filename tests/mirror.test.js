import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, torsoAffine, facesCamera, fillHips, bind, bend, blend, swing, steady } from '../extension/src/mirror/skin.js'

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

test('turning the left shoulder back carries the chest towards it and leaves the shoulders where they are', () => {
  const live = pose.map((p, i) => (i === 11 ? [...p, 60] : i === 12 ? [...p, -60] : p))
  const [chest, shoulder] = bend(bind([[250, 170], [300, 100]], pose), live)
  assert.ok(chest[0] > 258, `chest at ${chest}`)
  assert.ok(Math.abs(shoulder[0] - 300) < 15, `shoulder at ${shoulder}`)
})

test('loose fabric trails a move, fitted fabric does not, and both settle', () => {
  const start = swing(null, [[0, 0], [0, 0]], [0, 1], 200), target = [[40, 0], [40, 0]]
  let cloth = swing(start, target, [0, 1], 200)
  assert.equal(cloth.at[0][0], 40)
  assert.ok(Math.abs(cloth.at[1][0] - 40) > 1 && Math.abs(cloth.at[1][0] - 40) <= 7.001)
  for (let i = 0; i < 80; i++) cloth = swing(cloth, target, [0, 1], 200)
  assert.ok(Math.abs(cloth.at[1][0] - 40) < 0.05)
})

test('the mirror shows the picture nearest the turn and only briefly two at once', () => {
  const [left, front, right] = [{ turn: -0.4 }, { turn: 0 }, { turn: 0.4 }], views = [left, front, right]
  assert.deepEqual(blend([front], 0.3), [[front, 1]])
  assert.deepEqual(blend(views, -0.9), [[left, 1]])
  assert.deepEqual(blend(views, 0.9), [[right, 1]])
  assert.deepEqual(blend(views, 0.1), [[front, 1]])
  assert.deepEqual(blend(views, 0.3), [[right, 1]])
  const both = blend(views, 0.2)
  assert.deepEqual(both.map(([v]) => v), [front, right])
  assert.ok(Math.abs(both[1][1] - 0.5) < 1e-9)
})

test('lying down hides the piece', () => {
  const lying = pose.map(([x, y, v]) => [400 - y, x, v])
  assert.equal(facesCamera(pose, lying), false)
  assert.equal(facesCamera(pose, pose), true)
})

test('hips under the desk are put back where the reference pose has them, moved with the shoulders', () => {
  const live = pose.map(([x, y, v], i) => (i === 23 || i === 24 ? [x, y, 0.1] : [x + 30, y + 10, v]))
  const filled = fillHips(live, pose)
  for (const i of [23, 24]) {
    assert.ok(Math.abs(filled[i][0] - (pose[i][0] + 30)) < 1e-6 && Math.abs(filled[i][1] - (pose[i][1] + 10)) < 1e-6, `hip ${i} at ${filled[i]}`)
  }
  assert.equal(fillHips(pose, pose), pose)
})
