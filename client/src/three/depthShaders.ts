import { Color, DoubleSide, ShaderMaterial } from 'three'
import { shade } from '../lib/theme'

/**
 * Shaders shared by the screen scenes (letter, voiceprint, capsule, guide).
 * Everything is drawn in the Ember halftone style: flat warm colour, with
 * shading expressed as dots that grow in shadow rather than a gradient.
 */

/** Screen-space halftone: 0..1 coverage of a dot grid whose dots grow as `shade` darkens. */
const HALFTONE_FN = /* glsl */ `
float halftone(vec2 frag, float cell, float shade) {
  vec2 g = frag / cell;
  vec2 c = fract(g) - 0.5;
  float r = mix(0.06, 0.5, clamp(shade, 0.0, 1.0));
  return 1.0 - smoothstep(r - 0.08, r, length(c));
}
`

/* ---------- paper: the letter sheet, the envelope and the guide's memory card ---------- */

const PAPER_VERTEX = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormal;
void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const PAPER_FRAGMENT = /* glsl */ `
uniform vec3 uPaper;
uniform vec3 uOutside;
uniform vec3 uInk;
uniform float uLines;
uniform float uWritten;
uniform float uPixel;
uniform float uAlpha;
varying vec2 vUv;
varying vec3 vNormal;
${HALFTONE_FN}
void main() {
  vec3 n = normalize(vNormal);
  bool front = gl_FrontFacing;
  if (!front) n = -n;
  float light = clamp(dot(n, normalize(vec3(-0.35, 0.55, 0.9))) * 0.55 + 0.5, 0.0, 1.0);
  vec3 base = front ? uPaper : uOutside;
  vec3 col = base * (0.78 + 0.22 * light);
  float dots = halftone(gl_FragCoord.xy, 5.0 * uPixel, (1.0 - light) * 0.9 + 0.08);
  col = mix(col, uInk, dots * (front ? 0.16 : 0.24));
  // handwriting: rows of ink that fill in left to right as the letter is spoken
  if (front && uLines > 0.0) {
    float rows = 7.0;
    float y = (vUv.y - 0.2) / 0.6;
    float row = floor(y * rows);
    float inRow = abs(fract(y * rows) - 0.5);
    float onLine = step(0.0, y) * step(y, 1.0) * (1.0 - smoothstep(0.05, 0.11, inRow));
    float reach = clamp(uWritten * rows - (rows - 1.0 - row), 0.0, 1.0);
    float x = (vUv.x - 0.16) / 0.68;
    float wiggle = 0.5 + 0.5 * sin(vUv.x * 90.0 + row * 7.0);
    float ink = onLine * step(0.0, x) * step(x, reach) * mix(0.55, 1.0, wiggle);
    col = mix(col, uInk, ink * uLines * 0.75);
  }
  gl_FragColor = vec4(col, uAlpha);
  #include <colorspace_fragment>
}
`

export type PaperMaterial = ShaderMaterial & {
  uniforms: {
    uPaper: { value: Color }
    uOutside: { value: Color }
    uInk: { value: Color }
    uLines: { value: number }
    uWritten: { value: number }
    uPixel: { value: number }
    uAlpha: { value: number }
  }
}

export function makePaperMaterial(lines = 0): PaperMaterial {
  return new ShaderMaterial({
    uniforms: {
      uPaper: { value: new Color(shade('--paper', '#fbf1e8')) },
      uOutside: { value: new Color(shade('--them', '#ffc46b')) },
      uInk: { value: new Color(shade('--paper-ink', '#7a3410')) },
      uLines: { value: lines },
      uWritten: { value: 0 },
      uPixel: { value: 1 },
      uAlpha: { value: 1 },
    },
    vertexShader: PAPER_VERTEX,
    fragmentShader: PAPER_FRAGMENT,
    side: DoubleSide,
  }) as PaperMaterial
}

/* ---------- shell: a solid Ember surface with a rim and halftone shading ---------- */

const SHELL_VERTEX = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`

const SHELL_FRAGMENT = /* glsl */ `
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uRim;
uniform float uPixel;
uniform float uGlow;
varying vec3 vNormal;
varying vec3 vView;
${HALFTONE_FN}
void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  float light = clamp(dot(n, normalize(vec3(-0.4, 0.7, 0.6))) * 0.5 + 0.5, 0.0, 1.0);
  float fres = pow(1.0 - clamp(dot(n, normalize(vView)), 0.0, 1.0), 2.2);
  vec3 col = mix(uA, uB, light);
  float dots = halftone(gl_FragCoord.xy, 4.5 * uPixel, 1.0 - light);
  col = mix(col, uA * 0.45, dots * 0.5);
  col += uRim * fres * (0.55 + uGlow);
  if (!gl_FrontFacing) col *= 0.55;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`

export type ShellMaterial = ShaderMaterial & {
  uniforms: { uA: { value: Color }; uB: { value: Color }; uRim: { value: Color }; uPixel: { value: number }; uGlow: { value: number } }
}

export function makeShellMaterial(a: string, b: string, rim: string): ShellMaterial {
  return new ShaderMaterial({
    uniforms: {
      uA: { value: new Color(a) },
      uB: { value: new Color(b) },
      uRim: { value: new Color(rim) },
      uPixel: { value: 1 },
      uGlow: { value: 0 },
    },
    vertexShader: SHELL_VERTEX,
    fragmentShader: SHELL_FRAGMENT,
    side: DoubleSide,
  }) as ShellMaterial
}

/* ---------- sparkles: the Ember four-point star as a point sprite ---------- */

export const SPARKLE_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 p = abs(gl_PointCoord - 0.5) * 2.0;
  // a four-point star: thin where both axes are far from the centre
  float star = 1.0 - smoothstep(0.0, 0.12, p.x * p.y * 3.2 + max(p.x, p.y) * 0.18 - 0.06);
  float core = 1.0 - smoothstep(0.0, 0.35, length(p));
  float a = max(star * step(max(p.x, p.y), 1.0), core);
  if (a <= 0.01) discard;
  gl_FragColor = vec4(vColor, a * vAlpha);
  #include <colorspace_fragment>
}
`

/* ---------- voiceprint: a ring whose thickness follows your voice round the clock ---------- */

export const PRINT_UNIFORM_BINS = 96

const PRINT_LOOKUP = /* glsl */ `
uniform float uLevels[${PRINT_UNIFORM_BINS}];
float levelAt(float u) {
  float f = fract(u) * ${PRINT_UNIFORM_BINS}.0;
  int i0 = int(floor(f)) % ${PRINT_UNIFORM_BINS};
  int i1 = (i0 + 1) % ${PRINT_UNIFORM_BINS};
  return mix(uLevels[i0], uLevels[i1], fract(f));
}
`

/**
 * A torus (geometry built with tube radius 1) whose tube swells with the level
 * at each angle. uSolid grows it from a thin wire into the finished sculpture.
 */
const PRINT_TUBE_VERTEX = /* glsl */ `
uniform float uSolid;
uniform float uMajor;
uniform float uTime;
${PRINT_LOOKUP}
varying vec3 vNormal;
varying vec3 vView;
void main() {
  // three's torus: uv.x runs round the ring. Start at 12 o'clock, clockwise.
  float u = 0.25 - uv.x;
  float lv = levelAt(u);
  vec2 dir = normalize(position.xy + vec2(1e-5));
  vec3 centre = vec3(dir * uMajor, 0.0);
  vec3 off = position - centre;
  float r = mix(0.025, 0.05 + 0.34 * lv, uSolid) * (1.0 + 0.04 * sin(uTime * 2.0 + uv.x * 40.0) * uSolid);
  vec3 p = centre + off * r;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vNormal = normalize(normalMatrix * off);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`

/** Spokes of halftone dots: one per bin, reaching out as far as the level. */
const PRINT_DOTS_VERTEX = /* glsl */ `
uniform float uPixel;
uniform float uMajor;
uniform float uSweep;
uniform float uFade;
uniform vec3 uA;
uniform vec3 uB;
${PRINT_LOOKUP}
attribute vec2 aSpoke;
varying vec3 vColor;
varying float vAlpha;
void main() {
  float u = aSpoke.x;
  float lv = levelAt(u);
  float a = 1.5707963 - u * 6.2831853;
  float reach = aSpoke.y * (0.06 + 0.6 * lv);
  float r = uMajor - 0.12 + reach;
  vec3 p = vec3(cos(a) * r, sin(a) * r, 0.0);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float written = step(u, uSweep + 0.002);
  gl_PointSize = uPixel * (5.0 + 7.0 * lv * (1.0 - aSpoke.y * 0.5)) * (5.0 / -mv.z);
  gl_Position = projectionMatrix * mv;
  vColor = mix(uA, uB, aSpoke.y);
  vAlpha = uFade * mix(0.16, 0.95 - aSpoke.y * 0.45, written) * step(aSpoke.y * (1.0 - written), 0.01);
}
`

export function printTubeShaders() {
  return { vertexShader: PRINT_TUBE_VERTEX, fragmentShader: SHELL_FRAGMENT }
}

export function printDotsVertex() {
  return PRINT_DOTS_VERTEX
}
