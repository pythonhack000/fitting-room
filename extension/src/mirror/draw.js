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
precision highp float; in vec2 uv; uniform sampler2D photo, cut, live; uniform vec2 size; uniform vec3 hands[2]; uniform float opacity; out vec4 c;
void main() {
  vec2 px = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec4 body = texture(live, px / size);
  float front = smoothstep(.4, .6, body.g);
  for (int i = 0; i < 2; i++) front = max(front, smoothstep(.4, .6, body.b) * (1. - smoothstep(.85, 1., distance(px, hands[i].xy) / max(hands[i].z, 1.))));
  float a = smoothstep(.4, .7, texture(cut, uv).r) * (1. - front) * opacity;
  c = vec4(texture(photo, uv).rgb * a, a);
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
  const texture = () => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t)
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v)
    return t
  }
  const frame = texture(), photo = texture(), cut = texture(), live = texture()
  const fill = (t, src) => {
    gl.bindTexture(gl.TEXTURE_2D, t)
    if (src.data) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, src.width, src.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, src.data)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
  }
  const index = triangles(), empty = gl.createVertexArray(), mesh = gl.createVertexArray(), atBuf = gl.createBuffer(), fromBuf = gl.createBuffer()
  gl.bindVertexArray(mesh)
  for (const [buf, name] of [[atBuf, 'at'], [fromBuf, 'from']]) {
    const loc = gl.getAttribLocation(cloth, name)
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  const use = (p, name, t, unit) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(gl.getUniformLocation(p, name), unit) }
  const uniform = (name) => gl.getUniformLocation(cloth, name)

  return {
    resize: (w, h) => { if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h } gl.viewport(0, 0, w, h) },
    /** The dressed photo, the mask of its clothes, and the grid points on it. */
    setGarment: (bitmap, parts, points) => {
      fill(photo, bitmap); fill(cut, parts)
      gl.bindBuffer(gl.ARRAY_BUFFER, fromBuf)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points.flatMap(([x, y]) => [x / bitmap.width, y / bitmap.height])), gl.STATIC_DRAW)
    },
    setBodyParts: (parts) => fill(live, parts),
    drawCamera: (source) => {
      fill(frame, source)
      gl.disable(gl.BLEND); gl.useProgram(video); use(video, 'photo', frame, 0)
      gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    },
    /** @param hands two circles as [x, y, radius] */
    drawGarment: (points, hands, opacity) => {
      gl.enable(gl.BLEND); gl.useProgram(cloth)
      use(cloth, 'photo', photo, 0); use(cloth, 'cut', cut, 1); use(cloth, 'live', live, 2)
      gl.uniform2f(uniform('size'), canvas.width, canvas.height); gl.uniform3fv(uniform('hands'), hands.flat()); gl.uniform1f(uniform('opacity'), opacity)
      gl.bindVertexArray(mesh); gl.bindBuffer(gl.ARRAY_BUFFER, atBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(points.flat()), gl.DYNAMIC_DRAW)
      gl.drawElements(gl.TRIANGLES, index.length, gl.UNSIGNED_SHORT, 0)
    },
  }
}
