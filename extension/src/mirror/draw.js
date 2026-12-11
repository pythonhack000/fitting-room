// Draws the mirror: the camera picture, and over it the garment bent to the body.
const VIDEO_VS = `#version 300 es
out vec2 uv;
void main() { vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1); uv = vec2(p.x, 1. - p.y); gl_Position = vec4(p * 2. - 1., 0, 1); }`
const VIDEO_FS = `#version 300 es
precision highp float; in vec2 uv; uniform sampler2D photo; out vec4 c;
void main() { c = vec4(texture(photo, uv).rgb, 1); }`
const CLOTH_VS = `#version 300 es
in vec2 at; in vec2 from; uniform vec2 size; out vec2 uv;
void main() { uv = from; gl_Position = vec4(at / size * vec2(2, -2) + vec2(-1, 1), 0, 1); }`
// hair and face stay in front of the garment, and so do bare hands, but not bare arms: a long sleeve covers those
const CLOTH_FS = `#version 300 es
precision highp float; in vec2 uv; uniform sampler2D photo, cut, live, now, before; uniform vec2 size; uniform vec3 hands[2]; uniform float opacity, relight; out vec4 c;
const float SOFT = 2.5;
float bright(vec3 x) { return dot(x, vec3(.3, .59, .11)); }
void main() {
  vec2 px = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec4 body = texture(live, px / size);
  float front = smoothstep(.4, .6, body.g);
  for (int i = 0; i < 2; i++) front = max(front, smoothstep(.4, .6, body.b) * (1. - smoothstep(.85, 1., distance(px, hands[i].xy) / max(hands[i].z, 1.))));
  vec4 cloth = texture(photo, uv);
  // where the shopper's own clothes show past the piece, its fabric runs on to the live outline of the body
  float fill = smoothstep(.35, .65, body.r) * smoothstep(.15, .5, cloth.a);
  float a = max(smoothstep(.4, .7, texture(cut, uv).r), fill) * (1. - front) * opacity;
  // the light and folds on the shopper's own clothes, now against then, fall on the new piece
  float lit = (bright(textureLod(now, px / size, SOFT).rgb) + .08) / (bright(textureLod(before, uv, SOFT).rgb) + .08);
  lit = mix(1., pow(clamp(lit, .5, 1.7), .85), smoothstep(.5, .9, body.r) * relight);
  c = vec4(cloth.rgb * lit * a, a);
}`

function program(gl, vs, fs) {
  const p = gl.createProgram()
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s)
  }
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p))
  return p
}

export const COLS = 28, ROWS = 36

/** Grid points over a box, row by row. */
export function grid({ x, y, w, h }) {
  return Array.from({ length: (COLS + 1) * (ROWS + 1) }, (_, i) => [x + w * (i % (COLS + 1)) / COLS, y + h * Math.floor(i / (COLS + 1)) / ROWS])
}
function triangles() {
  const out = []
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) { const a = r * (COLS + 1) + c, b = a + COLS + 1; out.push(a, a + 1, b, b, a + 1, b + 1) }
  return new Uint16Array(out)
}

export function makeStage(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, preserveDrawingBuffer: true })
  if (!gl) throw new Error('The mirror needs a graphics card, and this browser does not offer one.')
  const video = program(gl, VIDEO_VS, VIDEO_FS), cloth = program(gl, CLOTH_VS, CLOTH_FS)
  const texture = (mips) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t)
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v)
    return t
  }
  const frame = texture(true), live = texture()
  const fill = (t, src) => {
    gl.bindTexture(gl.TEXTURE_2D, t)
    if (src.data) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, src.width, src.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, src.data)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
  }
  const index = triangles(), empty = gl.createVertexArray(), mesh = gl.createVertexArray(), atBuf = gl.createBuffer()
  gl.bindVertexArray(mesh)
  const points2d = (buf, name) => {
    const loc = gl.getAttribLocation(cloth, name)
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  }
  points2d(atBuf, 'at')
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  const use = (p, name, t, unit) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(gl.getUniformLocation(p, name), unit) }
  const uniform = (name) => gl.getUniformLocation(cloth, name)

  return {
    resize: (w, h) => { if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h } gl.viewport(0, 0, w, h) },
    /** The fabric, the mask of the piece, the grid points on it, and the picture from before it was put on. */
    load: ({ bitmap, cloth: fabric, parts, points, before: then }) => {
      const g = { photo: texture(), cut: texture(), before: texture(true), from: gl.createBuffer(), relight: then ? 1 : 0 }
      fill(g.photo, fabric); fill(g.cut, parts)
      fill(g.before, then || fabric); gl.generateMipmap(gl.TEXTURE_2D)
      gl.bindBuffer(gl.ARRAY_BUFFER, g.from)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points.flatMap(([x, y]) => [x / bitmap.width, y / bitmap.height])), gl.STATIC_DRAW)
      return g
    },
    unload: (g) => { for (const t of [g.photo, g.cut, g.before]) gl.deleteTexture(t); gl.deleteBuffer(g.from) },
    setBodyParts: (parts) => fill(live, parts),
    drawCamera: (source) => {
      fill(frame, source); gl.generateMipmap(gl.TEXTURE_2D)
      gl.disable(gl.BLEND); gl.useProgram(video); use(video, 'photo', frame, 0)
      gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    },
    /** @param hands two circles as [x, y, radius] */
    drawGarment: (g, points, hands, opacity) => {
      gl.enable(gl.BLEND); gl.useProgram(cloth)
      use(cloth, 'photo', g.photo, 0); use(cloth, 'cut', g.cut, 1); use(cloth, 'live', live, 2); use(cloth, 'now', frame, 3); use(cloth, 'before', g.before, 4)
      gl.uniform1f(uniform('relight'), g.relight)
      gl.uniform2f(uniform('size'), canvas.width, canvas.height); gl.uniform3fv(uniform('hands'), hands.flat()); gl.uniform1f(uniform('opacity'), opacity)
      gl.bindVertexArray(mesh); points2d(g.from, 'from'); gl.bindBuffer(gl.ARRAY_BUFFER, atBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points.flat()), gl.DYNAMIC_DRAW)
      gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0)
    },
  }
}
