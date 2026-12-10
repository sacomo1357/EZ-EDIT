/**
 * GPU pass for the preview: chroma key + colour correction + LUT in one fragment shader.
 * The CPU version (getImageData + a per-pixel loop) had to pull every video frame back from the GPU,
 * which is what made scrubbing and playback stutter. Here the frame is uploaded as a texture and the
 * result is read back by `drawImage` (GPU→GPU).
 *
 * The maths is the same as the export (chromakey / geq in export.ts, lutrgb / colorchannelmixer / lut3d /
 * convolution there for the colour part, see colorParams() in color.ts).
 */
import type { ColorParams, LutData } from "./color";

export interface ChromaUniforms {
  /** key colour, 0..1 */
  key: [number, number, number];
  similarity: number;
  blend: number;
  /** 0..1 */
  shadow: number;
  /** key colour's strongest channel is pulled down to the other two's average by `amount` */
  despill?: { channel: 0 | 1 | 2; amount: number } | null;
}

export interface FxOptions {
  chroma?: ChromaUniforms | null;
  color?: ColorParams | null;
  lut?: { key: string; data: LutData; intensity: number } | null;
  /** baked HSL / curves / wheels (lib/grade.ts), applied before the external LUT */
  grade?: { key: string; data: LutData } | null;
  /** changes every frame so the film grain moves */
  seed?: number;
}

const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = vec2(aPos.x, -aPos.y) * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vUv;
uniform sampler2D uTex;
uniform sampler2D uLut;
uniform sampler2D uGrade;
uniform vec2 uTexel;
// chroma key
uniform float uChroma;
uniform vec3 uKey;
uniform vec3 uP; // similarity, blend, shadow
uniform vec4 uDespill; // xyz = one-hot key channel, w = amount (0 = off)
// colour
uniform float uColor;
uniform vec3 uGain;
uniform vec4 uTone; // shadows, highlights, contrast, saturation
uniform vec2 uSV;   // sharpen, vignette
uniform vec2 uGrain; // amount, per-frame seed
// lut
uniform float uLutMix;
uniform float uLutSize;
// baked HSL / curves / wheels
uniform float uGradeOn;
uniform float uGradeSize;

const vec3 LUMA = vec3(0.299, 0.587, 0.114);

vec3 lutSample(sampler2D tex, float n, vec3 c) {
  c = clamp(c, 0.0, 1.0);
  float bf = c.b * (n - 1.0);
  float b0 = floor(bf);
  float b1 = min(b0 + 1.0, n - 1.0);
  float f = bf - b0;
  float y = (c.g * (n - 1.0) + 0.5) / n;
  float xr = c.r * (n - 1.0) + 0.5;
  vec3 a = texture2D(tex, vec2((b0 * n + xr) / (n * n), y)).rgb;
  vec3 b = texture2D(tex, vec2((b1 * n + xr) / (n * n), y)).rgb;
  return mix(a, b, f);
}

vec3 grade(vec3 x) {
  x = clamp(x * uGain, 0.0, 1.0);
  vec3 inv = 1.0 - x;
  x = clamp(x + uTone.x * inv * inv * inv + uTone.y * x * x * x, 0.0, 1.0);
  x = clamp((x - 0.5) * uTone.z + 0.5, 0.0, 1.0);
  float l = dot(x, LUMA);
  x = clamp(l + uTone.w * (x - l), 0.0, 1.0);
  if (uGradeOn > 0.5) x = lutSample(uGrade, uGradeSize, x);
  if (uLutMix > 0.0) x = mix(x, lutSample(uLut, uLutSize, x), uLutMix);
  return x;
}

void main() {
  vec4 c = texture2D(uTex, vUv);
  vec3 rgb = c.rgb;
  float a = c.a;

  if (uChroma > 0.5) {
    vec2 kc = vec2(dot(uKey, vec3(-0.168736, -0.331264, 0.5)), dot(uKey, vec3(0.5, -0.418688, -0.081312)));
    vec2 pc = vec2(dot(c.rgb, vec3(-0.168736, -0.331264, 0.5)), dot(c.rgb, vec3(0.5, -0.418688, -0.081312)));
    vec2 d = pc - kc;
    float d2 = dot(d, d) * 0.5;
    float sim = uP.x;
    float blend = uP.y;
    float shadow = uP.z;
    float hi = sim + blend;
    if (d2 < hi * hi) {
      float ak = d2 <= sim * sim ? 0.0 : (sqrt(d2) - sim) / blend;
      if (shadow <= 0.0) {
        a *= ak;
      } else {
        float ky = max(1.0 / 255.0, dot(uKey, LUMA));
        float shade = clamp(1.0 - dot(c.rgb, LUMA) / ky, 0.0, 1.0);
        float aa = ak + (1.0 - ak) * shadow * shade * (1.0 - ak);
        float scale = aa > 0.0001 ? ak / aa : 0.0;
        rgb *= scale;
        a *= aa;
      }
    }
    if (uDespill.w > 0.0) {
      float ck = dot(rgb, uDespill.xyz);
      vec3 o = rgb * (1.0 - uDespill.xyz);
      float spill = ck - (o.x + o.y + o.z) * 0.5;
      rgb -= uDespill.xyz * max(spill, 0.0) * uDespill.w;
    }
  }

  if (uColor > 0.5) {
    vec3 g = grade(rgb);
    if (uSV.x > 0.0) {
      vec3 n1 = grade(texture2D(uTex, vUv + vec2(uTexel.x, 0.0)).rgb);
      vec3 n2 = grade(texture2D(uTex, vUv - vec2(uTexel.x, 0.0)).rgb);
      vec3 n3 = grade(texture2D(uTex, vUv + vec2(0.0, uTexel.y)).rgb);
      vec3 n4 = grade(texture2D(uTex, vUv - vec2(0.0, uTexel.y)).rgb);
      g = clamp(g + uSV.x * (4.0 * g - n1 - n2 - n3 - n4), 0.0, 1.0);
    }
    if (uSV.y > 0.0) {
      float t = clamp((length(vUv - 0.5) * 1.41421356 * 2.0 - 0.25) / 0.75, 0.0, 1.0);
      g *= 1.0 - uSV.y * t * t * (3.0 - 2.0 * t);
    }
    if (uGrain.x > 0.0) {
      // one uniform random value per source pixel and frame, added to all three channels (export: noise=…:c0f=t+u)
      vec2 px = floor(vUv / uTexel) + vec2(uGrain.y * 37.0, uGrain.y * 91.0);
      float h = fract(sin(dot(px, vec2(12.9898, 78.233))) * 43758.5453);
      g = clamp(g + (h - 0.5) * uGrain.x * 0.2, 0.0, 1.0);
    }
    rgb = g;
  }
  gl_FragColor = vec4(rgb * a, a);
}`;

interface GLState {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  tex: WebGLTexture;
  lutTex: WebGLTexture;
  lutKey: string;
  gradeTex: WebGLTexture;
  gradeKey: string;
  u: Record<string, WebGLUniformLocation | null>;
}

/** `failed`: WebGL is not usable here, callers fall back to the CPU key for good. */
export const glState = { failed: false };

let st: GLState | null = null;

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
  return s;
}

const UNIFORMS = [
  "uTex", "uLut", "uGrade", "uTexel", "uChroma", "uKey", "uP", "uColor", "uGain", "uTone", "uSV", "uLutMix", "uLutSize",
  "uGradeOn", "uGradeSize", "uGrain", "uDespill",
];

/** Uploads a 3D LUT as a (n·n)×n strip: slice b starts at x = b·n, inside it x = red, y = green. */
function uploadLut(gl: WebGLRenderingContext, unit: number, tex: WebGLTexture, data: LutData) {
  const n = data.size;
  const px = new Uint8Array(n * n * n * 4);
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const i = ((b * n + g) * n + r) * 3;
        const o4 = (g * (n * n) + b * n + r) * 4;
        px[o4] = Math.round(data.rgb[i] * 255);
        px[o4 + 1] = Math.round(data.rgb[i + 1] * 255);
        px[o4 + 2] = Math.round(data.rgb[i + 2] * 255);
        px[o4 + 3] = 255;
      }
    }
  }
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, n * n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
  gl.activeTexture(gl.TEXTURE0);
}

function init(): GLState | null {
  if (st) return st;
  if (glState.failed || typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 2;
    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error("no webgl");
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const mkTex = (unit: number) => {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return t;
    };
    const tex = mkTex(0);
    const lutTex = mkTex(1);
    const gradeTex = mkTex(2);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.disable(gl.BLEND);

    const u: GLState["u"] = {};
    for (const name of UNIFORMS) u[name] = gl.getUniformLocation(prog, name);
    gl.uniform1i(u.uTex, 0);
    gl.uniform1i(u.uLut, 1);
    gl.uniform1i(u.uGrade, 2);

    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      st = null; // rebuilt on the next call
    });
    st = { canvas, gl, tex, lutTex, lutKey: "", gradeTex, gradeKey: "", u };
    return st;
  } catch {
    glState.failed = true;
    return null;
  }
}

export interface FxResult {
  canvas: HTMLCanvasElement;
  /** size of the rendered area, in the canvas' top-left corner */
  w: number;
  h: number;
}

/** Draws the rendered area into `ctx` at (0,0) scaled to dw×dh. */
export function blitFx(ctx: CanvasRenderingContext2D, r: FxResult, dw = r.w, dh = r.h) {
  ctx.drawImage(r.canvas, 0, 0, r.w, r.h, 0, 0, dw, dh);
}

/**
 * Runs `src` through the shader into a w×h area. The returned canvas is shared: draw it before the next call.
 * Returns null when the GPU path is unavailable or the frame can't be uploaded, so the caller can use the
 * CPU version (chroma) or skip the effect (colour).
 */
export function renderFx(src: CanvasImageSource, w: number, h: number, o: FxOptions): FxResult | null {
  const s = init();
  if (!s) return null;
  const { gl, canvas, u } = s;
  try {
    // the canvas only ever grows, so alternating layer sizes never reallocate the drawing buffer
    if (canvas.width < w || canvas.height < h) {
      canvas.width = Math.max(canvas.width, w);
      canvas.height = Math.max(canvas.height, h);
    }
    // the viewport sits at the top of the canvas so the area reads back from the top-left corner
    gl.viewport(0, canvas.height - h, w, h);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, s.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
    const sw = (src as { videoWidth?: number; width?: number }).videoWidth || (src as { width?: number }).width || w;
    const sh = (src as { videoHeight?: number; height?: number }).videoHeight || (src as { height?: number }).height || h;
    gl.uniform2f(u.uTexel, 1 / sw, 1 / sh);

    const ch = o.chroma;
    gl.uniform1f(u.uChroma, ch ? 1 : 0);
    if (ch) {
      gl.uniform3f(u.uKey, ch.key[0], ch.key[1], ch.key[2]);
      gl.uniform3f(u.uP, ch.similarity, Math.max(1e-4, ch.blend), ch.shadow);
      const de = ch.despill;
      gl.uniform4f(u.uDespill, de?.channel === 0 ? 1 : 0, de?.channel === 1 ? 1 : 0, de?.channel === 2 ? 1 : 0, de?.amount ?? 0);
    }

    const co = o.color;
    gl.uniform1f(u.uColor, co ? 1 : 0);
    if (co) {
      gl.uniform3f(u.uGain, co.gain[0], co.gain[1], co.gain[2]);
      gl.uniform4f(u.uTone, co.shadows, co.highlights, co.contrast, co.saturation);
      gl.uniform2f(u.uSV, co.sharpen, co.vignette);
      gl.uniform2f(u.uGrain, co.grain, (o.seed ?? 0) % 997);
    }

    const lut = co ? o.lut : null;
    gl.uniform1f(u.uLutMix, lut ? Math.max(0, Math.min(1, lut.intensity)) : 0);
    if (lut) {
      if (s.lutKey !== lut.key) {
        uploadLut(gl, 1, s.lutTex, lut.data);
        s.lutKey = lut.key;
      }
      gl.uniform1f(u.uLutSize, lut.data.size);
    }

    const grade = co ? o.grade : null;
    gl.uniform1f(u.uGradeOn, grade ? 1 : 0);
    if (grade) {
      if (s.gradeKey !== grade.key) {
        uploadLut(gl, 2, s.gradeTex, grade.data);
        s.gradeKey = grade.key;
      }
      gl.uniform1f(u.uGradeSize, grade.data.size);
    }

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (gl.isContextLost()) return null;
    return { canvas, w, h };
  } catch {
    // frame not decodable yet / tainted source: let the caller decide
    return null;
  }
}
