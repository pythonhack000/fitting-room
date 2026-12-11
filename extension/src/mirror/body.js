// Finds the body in a picture: where its joints are, and which pixels are clothes, skin or hair.
import { PoseLandmarker, ImageSegmenter } from '../../vendor/mediapipe/vision_bundle.mjs'

const MODELS = 'https://storage.googleapis.com/mediapipe-models'
const POSE = `${MODELS}/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task`
const PARTS = `${MODELS}/image_segmenter/selfie_multiclass_256x256/float32/1/selfie_multiclass_256x256.tflite`
const HAIR = 1, SKIN = 2, FACE = 3, CLOTHES = 4

async function model(url) {
  const cache = await caches.open('models')
  let res = await cache.match(url)
  if (!res) {
    res = await fetch(url)
    if (!res.ok) throw new Error('The mirror could not load. Check your connection and try again.')
    await cache.put(url, res.clone())
  }
  return new Uint8Array(await res.arrayBuffer())
}

const toPixels = (landmarks, w, h) => landmarks.map((l) => [l.x * w, l.y * h, l.visibility ?? 1, l.z * w])

export async function loadBody() {
  const local = (file) => chrome.runtime.getURL(`vendor/mediapipe/${file}`)
  const wasm = { wasmLoaderPath: local('vision_wasm_internal.js'), wasmBinaryPath: local('vision_wasm_internal.wasm') }
  const [poseModel, partsModel] = await Promise.all([model(POSE), model(PARTS)])
  const make = (Task, bytes, runningMode, more) => Task.createFromOptions(wasm, { baseOptions: { modelAssetBuffer: bytes.slice(), delegate: 'GPU' }, runningMode, ...more })
  const masks = { outputCategoryMask: true, outputConfidenceMasks: false }
  const livePose = await make(PoseLandmarker, poseModel, 'VIDEO', { numPoses: 1 })
  const liveParts = await make(ImageSegmenter, partsModel, 'VIDEO', masks)
  const stillPose = await make(PoseLandmarker, poseModel, 'IMAGE', { numPoses: 1 })
  const stillParts = await make(ImageSegmenter, partsModel, 'IMAGE', masks)

  // one byte per channel: clothes, then hair and face, then bare skin
  // stray patches of wallpaper also get called clothes; only the biggest patch is the person
  function biggestPatch({ data, width, height }) {
    const patch = new Int32Array(width * height), stack = []
    let best = 0, bestSize = 0, count = 0
    for (let seed = 0; seed < patch.length; seed++) {
      if (!data[seed * 4] || patch[seed]) continue
      let size = 0
      patch[seed] = ++count; stack.push(seed)
      while (stack.length) {
        const i = stack.pop(), x = i % width
        size++
        for (const n of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
          if (n >= 0 && n < patch.length && data[n * 4] && !patch[n]) { patch[n] = count; stack.push(n) }
        }
      }
      if (size > bestSize) { best = count; bestSize = size }
    }
    for (let i = 0; i < patch.length; i++) if (patch[i] !== best) data[i * 4] = 0
  }

  function partsImage(result) {
    const mask = result.categoryMask, classes = mask.getAsUint8Array(), out = new Uint8Array(classes.length * 4)
    classes.forEach((c, i) => {
      out[i * 4] = c === CLOTHES ? 255 : 0
      out[i * 4 + 1] = c === HAIR || c === FACE ? 255 : 0
      out[i * 4 + 2] = c === SKIN ? 255 : 0
    })
    const image = { data: out, width: mask.width, height: mask.height }
    mask.close()
    return image
  }

  return {
    /** Joints in the current video frame, or null when nobody is there. */
    livePose: (video, at) => {
      const found = livePose.detectForVideo(video, at).landmarks[0]
      return found ? toPixels(found, video.videoWidth, video.videoHeight) : null
    },
    liveParts: (source, at) => { let out; liveParts.segmentForVideo(source, at, (r) => { out = partsImage(r) }); return out },
    still: (bitmap) => {
      const found = stillPose.detect(bitmap).landmarks[0]
      let parts; stillParts.segment(bitmap, (r) => { parts = partsImage(r) })
      biggestPatch(parts)
      return { pose: found ? toPixels(found, bitmap.width, bitmap.height) : null, parts }
    },
  }
}
