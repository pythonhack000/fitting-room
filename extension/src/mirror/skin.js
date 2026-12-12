// Makes a garment cut from one photo follow a moving body. The garment lies on a grid; every grid point is
// tied to the nearby bones, and each frame the bones carry the grid from the photo's pose to the live pose.
// Pure maths on [x, y] pixel points, indexed the way MediaPipe numbers pose landmarks.

const L_SHOULDER = 11, R_SHOULDER = 12, L_HIP = 23, R_HIP = 24
const LIMBS = [[11, 13], [13, 15], [12, 14], [14, 16], [23, 25], [25, 27], [24, 26], [26, 28]]
const MIN_VISIBLE = 0.5
const REACH = 0.04      // in torso lengths: how softly bones blend where they meet
const FALLOFF = 4
const LIMB_STRETCH = [0.35, 1.8]
const MAX_LEAN = 0.6          // radians the torso may lean away from the dressed picture before the piece hides
const HIPS_SEEN = 0.5
const CHEST_DEPTH = 0.28      // how far the front stands out, in shoulder widths
const CHEST_WIDTH = 1.15
const SWING = 0.035           // how far loose fabric may trail the body, in torso lengths
const SPRING = [0.9, 0.3]     // pull back to the body, from fitted to loose
const DAMPING = 0.72
const CALM = 0.35, PASSES_AT = 0.04   // pose smoothing, and the move (in torso lengths) that gets none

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
  const down = (p) => { const a = mid(p[L_SHOULDER], p[R_SHOULDER]), b = mid(p[L_HIP], p[R_HIP]); return Math.atan2(b[0] - a[0], b[1] - a[1]) }
  const lean = Math.abs(down(to) - down(from))
  return t[0] * t[3] - t[1] * t[2] > 0 && width(to) > 0.35 * width(from) && Math.min(lean, 2 * Math.PI - lean) < MAX_LEAN
}

/**
 * At a laptop the hips are usually under the desk. Then they are put where the reference pose has them,
 * measured from the shoulders, so the torso keeps its shape.
 */
export function fillHips(pose, ref) {
  if (Math.min(pose[L_HIP][2], pose[R_HIP][2]) > HIPS_SEEN) return pose
  const toFrame = (p) => {
    const a = p[R_SHOULDER], b = p[L_SHOULDER], w = dist(a, b) || 1
    return { o: mid(a, b), u: [(b[0] - a[0]) / w, (b[1] - a[1]) / w], w }
  }
  const r = toFrame(ref), l = toFrame(pose)
  const local = (q) => { const dx = q[0] - r.o[0], dy = q[1] - r.o[1]; return [(dx * r.u[0] + dy * r.u[1]) / r.w, (-dx * r.u[1] + dy * r.u[0]) / r.w] }
  const place = ([x, y]) => [l.o[0] + (x * l.u[0] - y * l.u[1]) * l.w, l.o[1] + (x * l.u[1] + y * l.u[0]) * l.w]
  return pose.map((p, i) => (i === L_HIP || i === R_HIP ? [...place(local(ref[i])), 1, p[3]] : p))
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
 * @param pose 33 points as [x, y, visibility, depth]; depth grows away from the camera
 */
export function bind(points, pose) {
  const size = torsoLength(pose)
  const limbs = LIMBS.filter(([a, b]) => pose[a][2] > MIN_VISIBLE && pose[b][2] > MIN_VISIBLE)
  const weights = points.map((p) => {
    const raw = [toTorso(p, pose), ...limbs.map(([a, b]) => toSegment(p, pose[a], pose[b]))].map((d) => 1 / (d / size + REACH) ** FALLOFF)
    const sum = raw.reduce((s, w) => s + w, 0)
    return raw.map((w) => w / sum)
  })
  const left = pose[L_SHOULDER], right = pose[R_SHOULDER], top = mid(left, right), hips = mid(pose[L_HIP], pose[R_HIP])
  const width = dist(left, right), across = [(left[0] - right[0]) / width, (left[1] - right[1]) / width]
  // how far each point stands out towards the camera, as on a rounded chest
  const depth = points.map((p, i) => {
    const u = ((p[0] - top[0]) * across[0] + (p[1] - top[1]) * across[1]) / (width * CHEST_WIDTH / 2)
    return weights[i][0] * width * CHEST_DEPTH * Math.sqrt(Math.max(0, 1 - u * u))
  })
  // shoulders hold the fabric, the hem and sleeves hang free
  const down = [(hips[0] - top[0]) / size, (hips[1] - top[1]) / size]
  const loose = points.map((p) => clamp(((p[0] - top[0]) * down[0] + (p[1] - top[1]) * down[1]) / size, 0, 1) ** 1.5)
  return { points, pose, limbs, weights, depth, loose }
}

/** Sine of the turn away from the camera: positive when the left shoulder goes back. */
export function turn(pose) {
  const [a, b] = [pose[R_SHOULDER], pose[L_SHOULDER]], deep = (b[3] ?? 0) - (a[3] ?? 0)
  return deep / Math.hypot(dist(a, b), deep)
}

/** Where the bound points are in a new pose. */
export function bend({ points, pose, limbs, weights, depth }, live) {
  const scale = torsoLength(live) / torsoLength(pose)
  const maps = [torsoAffine(pose, live), ...limbs.map(([a, b]) => limbAffine([pose[a], pose[b]], [live[a], live[b]], scale))]
  const a = live[R_SHOULDER], b = live[L_SHOULDER], width = dist(a, b)
  const shift = (turn(live) - turn(pose)) * scale / width, sx = (b[0] - a[0]) * shift, sy = (b[1] - a[1]) * shift
  return points.map((p, i) => {
    let x = depth[i] * sx, y = depth[i] * sy
    maps.forEach((m, k) => { const w = weights[i][k], q = apply(m, p); x += w * q[0]; y += w * q[1] })
    return [x, y]
  })
}

/**
 * Which dressed pictures to show at this turn, as [view, strength], drawn in order. Between two pictures the
 * nearer one shows alone for most of the way, so the two are only seen through each other briefly.
 * @param views sorted by turn
 */
export function blend(views, at) {
  const next = views.findIndex((v) => v.turn >= at)
  if (next <= 0) return [[next < 0 ? views.at(-1) : views[0], 1]]
  const from = views[next - 1], to = views[next]
  const x = clamp(((at - from.turn) / (to.turn - from.turn) - 0.35) / 0.3, 0, 1), strength = x * x * (3 - 2 * x)
  return strength >= 1 ? [[to, 1]] : strength <= 0 ? [[from, 1]] : [[from, 1], [to, strength]]
}

/** Lets loose fabric swing: each point springs to where the body puts it. Returns the next { at, speed }. */
export function swing(cloth, targets, loose, size) {
  if (!cloth) return { at: targets, speed: targets.map(() => [0, 0]) }
  const speed = [], at = targets.map((t, i) => {
    const k = SPRING[0] + (SPRING[1] - SPRING[0]) * loose[i], reach = SWING * size * loose[i]
    const v = [0, 1].map((n) => (cloth.speed[i][n] + (t[n] - cloth.at[i][n]) * k) * DAMPING)
    const off = [cloth.at[i][0] + v[0] - t[0], cloth.at[i][1] + v[1] - t[1]], far = Math.hypot(...off)
    speed.push(v)
    const hold = far > reach ? reach / far : 1
    return [t[0] + off[0] * hold, t[1] + off[1] * hold]
  })
  return { at, speed }
}

/** Steadies a pose: small jitter is damped, a real move passes straight through. */
export function steady(prev, next, size) {
  if (!prev) return next
  return next.map((p, i) => {
    const k = clamp(CALM + dist(p, prev[i]) / (size * PASSES_AT), CALM, 1)
    return [prev[i][0] + (p[0] - prev[i][0]) * k, prev[i][1] + (p[1] - prev[i][1]) * k, p[2], (prev[i][3] ?? 0) + ((p[3] ?? 0) - (prev[i][3] ?? 0)) * CALM]
  })
}
