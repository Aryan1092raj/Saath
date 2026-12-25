/**
 * The bridge's halftone ribbon: a fixed grid of dots laid along the curve
 * between the orbs. The ribbon slowly twists in depth, dots shrink toward its
 * edges and a size wave travels from you to them. Colour runs orange to amber.
 *
 * Interactive parts: dots near the pointer (uPointer, in ndc) brighten, grow
 * and scatter away from it; a tap sends a bright wave along the ribbon
 * (uWave is the head, 0 = your end, 1 = theirs, negative = none).
 */
export const RIBBON_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uPixel;
uniform float uSize;
uniform float uWidth;
uniform vec3 uA;
uniform vec3 uB;
uniform vec3 uFrom;
uniform vec3 uTo;
uniform vec3 uCtrl;
uniform float uProgress;
uniform vec2 uPointer;
uniform float uPointerOn;
uniform float uAspect;
uniform float uWave;
uniform float uWaveAmp;
attribute vec2 aGrid;
varying vec3 vColor;
varying float vAlpha;
vec3 bez(float t, vec3 a, vec3 c, vec3 b) { float it = 1.0 - t; return it * it * a + 2.0 * it * t * c + t * t * b; }
vec3 dbez(float t, vec3 a, vec3 c, vec3 b) { return 2.0 * (1.0 - t) * (c - a) + 2.0 * t * (b - c); }
void main() {
  float t = aGrid.x;
  float j = aGrid.y;
  vec3 p = bez(t, uFrom, uCtrl, uTo);
  vec3 tg = normalize(dbez(t, uFrom, uCtrl, uTo));
  vec3 n = vec3(-tg.y, tg.x, 0.0);
  float mid = sin(t * 3.14159);
  float twist = t * 4.0 - uTime * 0.35;
  vec3 side = n * cos(twist) + vec3(0.0, 0.0, 1.0) * sin(twist);
  p += side * j * uWidth * (0.3 + 0.7 * mid);
  float edge = pow(1.0 - abs(j), 0.85);
  float wave = 0.72 + 0.28 * sin(t * 16.0 - uTime * 2.0);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec4 clip = projectionMatrix * mv;
  vec2 d2 = (clip.xy / clip.w - uPointer) * vec2(uAspect, 1.0);
  float dist = length(d2);
  float near = uPointerOn * (1.0 - smoothstep(0.0, 0.34, dist));
  vec2 away = dist > 0.0001 ? d2 / dist : vec2(0.0);
  mv.xy += away * near * near * 0.18;
  mv.z += near * 0.22;
  float wv = uWave < 0.0 ? 0.0 : uWaveAmp * exp(-pow((t - uWave) / 0.075, 2.0));
  float lit = 1.0 - smoothstep(uProgress - 0.015, uProgress + 0.035, t);
  gl_PointSize = uSize * uPixel * (1.0 / -mv.z) * edge * wave * (0.45 + 0.55 * mid) * mix(0.75, 1.0, lit)
    * (1.0 + near * 0.85 + wv * 1.5);
  gl_Position = projectionMatrix * mv;
  vColor = mix(mix(uA, uB, t), vec3(1.0, 0.94, 0.84), clamp(near * 0.45 + wv * 0.55, 0.0, 0.8));
  vAlpha = min(1.0, smoothstep(0.0, 0.05, t) * smoothstep(1.0, 0.95, t) * mix(0.28, 1.0, lit) * (1.0 + near * 0.7 + wv));
}
`
