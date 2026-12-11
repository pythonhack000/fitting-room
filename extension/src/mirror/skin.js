// Makes a garment cut from one photo follow a moving body. The garment lies on a grid; every grid point is
// tied to the nearby bones, and each frame the bones carry the grid from the photo's pose to the live pose.
// Pure maths on [x, y] pixel points, indexed the way MediaPipe numbers pose landmarks.

const L_SHOULDER = 11, R_SHOULDER = 12, L_HIP = 23, R_HIP = 24
const LIMBS = [[11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28]]
const MIN_VISIBLE = 0.5
const REACH = 0.04      // in torso lengths: how softly bones blend where they meet
const FALLOFF = 4
const LIMB_STRETCH = [0.35, 1.8]

const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]

const torsoPoints = (p) => [p[L_SHOULDER], p[R_SHOULDER], mid(p[L_HIP], p[R_HIP])]
export const torsoLength = (p) => dist(mid(p[L_SHOULDER], p[R_SHOULDER]), mid(p[L_HIP], p[R_HIP]))

/** The affine map that takes both shoulders and the middle of the hips from one pose to the other. */
export function torsoAffine(from, to) {
  const [a, b, c] = torsoPoints(from), [A, B, C] = torsoPoints(to)
  const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - a[0], vy = c[1] - a[1]
  const det = ux * vy - uy * vx
  const Ux = B[0] - A[0], Uy = B[1] - A[1], Vx = C[0] - A[0], Vy = C[1] - A[1]
  const m0 = (Ux * vy - Vx * uy) / det, m2 = (Vx * ux - Ux * vx) / det
  const m1 = (Uy * vy - Vy * uy) / det, m3 = (Vy * ux - Uy * vx) / det
  return [m0, m1, m2, m3, A[0] - m0 * a[0] - m2 * a[1], A[1] - m1 * a[0] - m3 * a[1]]
}

/** Turned around or edge-on, a photo of the front has nothing true to show. */
export function facesCamera(from, to) {
  const t = torsoAffine(from, to)
  const width = (p) => dist(p[L_SHOULDER], p[R_SHOULDER]) / torsoLength(p)
  return t[0] * t[3] - t[1] * t[2] > 0 && width(to) > 0.35 * width(from)
}

// along the bone it stretches with the bone; across it, it keeps the body's scale
function limbAffine([a, b], [A, B], scale) {
  const len = dist(a, b) || 1, LEN = dist(A, B) || 1
  const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, Ux = (B[0] - A[0]) / LEN, Uy = (B[1] - A[1]) / LEN
  const along = clamp(LEN / len, LIMB_STRETCH[0] * scale, LIMB_STRETCH[1] * scale)
  const m0 = along * Ux * ux + scale * Uy * uy, m1 = along * Uy * ux - scale * Ux * uy
  const m2 = along * Ux * uy - scale * Uy * ux, m3 = along * Uy * uy + scale * Ux * ux
  return [m0, m1, m2, m3, A[0] - m0 * a[0] - m2 * a[1], A[1] - m1 * a[0] - m3 * a[1]]
}

function toSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1)
  return dist(p, [a[0] + t * dx, a[1] + t * dy])
}
function toTorso(p, pose) {
  const quad = [pose[L_SHOULDER], pose[R_SHOULDER], pose[R_HIP], pose[L_HIP]]
  const edges = quad.map((a, i) => [a, quad[(i + 1) % 4]])
  const sides = edges.map(([a, b]) => Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])))
  if (sides.every((s) => s >= 0) || sides.every((s) => s <= 0)) return 0
  return Math.min(...edges.map(([a, b]) => toSegment(p, a, b)))
}

/**
 * Ties a grid of points to the bones of the pose they were photographed in.
 * @param pose 33 points as [x, y, visibility]
 */
export function bind(points, pose) {
  const size = torsoLength(pose)
  const limbs = LIMBS.filter(([a, b]) => pose[a][2] > MIN_VISIBLE && pose[b][2] > MIN_VISIBLE)
  const weights = points.map((p) => {
    const raw = [toTorso(p, pose), ...limbs.map(([a, b]) => toSegment(p, pose[a], pose[b]))].map((d) => 1 / (d / size + REACH) ** FALLOFF)
    const sum = raw.reduce((s, w) => s + w, 0)
    return raw.map((w) => w / sum)
  })
  return { points, pose, limbs, weights }
}

/** Where the bound points are in a new pose. */
export function bend({ points, pose, limbs, weights }, live) {
  const scale = torsoLength(live) / torsoLength(pose)
  const maps = [torsoAffine(pose, live), ...limbs.map(([a, b]) => limbAffine([pose[a], pose[b]], [live[a], live[b]], scale))]
  return points.map((p, i) => {
    let x = 0, y = 0
    maps.forEach((m, k) => { const w = weights[i][k], q = apply(m, p); x += w * q[0]; y += w * q[1] })
    return [x, y]
  })
}

/** Steadies a pose: small jitter is damped, a real move passes straight through. */
export function steady(prev, next, size) {
  if (!prev) return next
  return next.map((p, i) => {
    const k = clamp(0.25 + dist(p, prev[i]) / (size * 0.08), 0.25, 1)
    return [prev[i][0] + (p[0] - prev[i][0]) * k, prev[i][1] + (p[1] - prev[i][1]) * k, p[2]]
  })
}
