import { AdditiveBlending, BackSide, Color, NormalBlending, ShaderMaterial } from 'three'
import { paletteKey, shade } from '../lib/theme'

/** 3D simplex noise (Ashima Arts / Stefan Gustavson, MIT). */
export const NOISE = /* glsl */ `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0);
  const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy));
  vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);
  vec3 l=1.0-g;
  vec3 i1=min(g.xyz,l.zxy);
  vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;
  vec3 x2=x0-i2+C.yyy;
  vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857;
  vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);
  vec4 x_=floor(j*ns.z);
  vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy;
  vec4 y=y_*ns.x+ns.yyyy;
  vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);
  vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0;
  vec4 s1=floor(b1)*2.0+1.0;
  vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;
  vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);
  vec3 p1=vec3(a0.zw,h.y);
  vec3 p2=vec3(a1.xy,h.z);
  vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);
  m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
`

const ORB_VERTEX = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uAmp;
varying vec3 vView;
varying vec3 vObj;
varying float vDisp;
${NOISE}
void main() {
  vec3 p = position;
  float t = uTime;
  float slow = snoise(p * 1.15 + vec3(t * 0.32, t * 0.21, -t * 0.27));
  float fast = snoise(p * 2.8 + vec3(-t * 0.9, t * 0.7, t * 0.6));
  float d = (slow * 0.75 + fast * (0.18 + uLevel * 0.55)) * uAmp;
  vDisp = d;
  vObj = p;
  vec4 mv = modelViewMatrix * vec4(p + normal * d, 1.0);
  vView = mv.xyz;
  gl_Position = projectionMatrix * mv;
}
`

const ORB_FRAGMENT = /* glsl */ `
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uRim;
uniform float uLevel;
uniform float uTime;
varying vec3 vView;
varying vec3 vObj;
varying float vDisp;
void main() {
  vec3 n = normalize(cross(dFdx(vView), dFdy(vView)));
  vec3 v = normalize(-vView);
  float facing = clamp(dot(n, v), 0.0, 1.0);
  float fres = pow(1.0 - facing, 2.4);
  // Colour bands drift across the surface like light through silk.
  float band = 0.5 + 0.5 * sin(vObj.y * 2.2 + vObj.x * 1.3 + uTime * 0.5 + vDisp * 6.0);
  vec3 base = mix(uColorA, uColorB, smoothstep(0.15, 0.95, band));
  vec3 L = normalize(vec3(-0.45, 0.75, 0.6));
  float diff = clamp(dot(n, L), 0.0, 1.0);
  float spec = pow(clamp(dot(reflect(-L, n), v), 0.0, 1.0), 28.0);
  vec3 col = base * (0.62 + 0.5 * diff);
  col += uRim * fres * (0.85 + uLevel * 1.1);
  col += vec3(1.0) * spec * 0.28;
  col += base * uLevel * 0.25;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`

const HALO_VERTEX = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`

const HALO_FRAGMENT = /* glsl */ `
uniform vec3 uRim;
uniform float uStrength;
varying vec3 vN;
varying vec3 vV;
void main() {
  // Back faces: the glow peaks just outside the orb and fades to nothing at the rim.
  float f = clamp(-dot(vN, vV), 0.0, 1.0);
  float i = pow(f, 2.2) * uStrength * 0.55;
  gl_FragColor = vec4(uRim, clamp(i, 0.0, 1.0));
  #include <colorspace_fragment>
}
`

export interface OrbUniforms {
  [key: string]: { value: unknown }
  uTime: { value: number }
  uLevel: { value: number }
  uAmp: { value: number }
  uColorA: { value: Color }
  uColorB: { value: Color }
  uRim: { value: Color }
}

export function makeOrbMaterial(): ShaderMaterial & { uniforms: OrbUniforms } {
  return new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uLevel: { value: 0 },
      uAmp: { value: 0.16 },
      uColorA: { value: new Color(PALETTES.idle.a) },
      uColorB: { value: new Color(PALETTES.idle.b) },
      uRim: { value: new Color(PALETTES.idle.rim) },
    },
    vertexShader: ORB_VERTEX,
    fragmentShader: ORB_FRAGMENT,
  }) as ShaderMaterial & { uniforms: OrbUniforms }
}

export function makeHaloMaterial(rim: Color): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uRim: { value: rim }, uStrength: { value: 1.6 } },
    vertexShader: HALO_VERTEX,
    fragmentShader: HALO_FRAGMENT,
    side: BackSide,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
  })
}

/** Soft round points; colour and alpha come from attributes and uniforms. */
export const POINT_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  float a = smoothstep(0.5, 0.0, d);
  a *= a;
  gl_FragColor = vec4(vColor, a * vAlpha);
  #include <colorspace_fragment>
}
`

/** Crisp halftone dots: hard-edged discs with a one-pixel soft rim, no glow. */
export const HALFTONE_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = 1.0 - smoothstep(0.42, 0.5, d);
  if (a <= 0.0) discard;
  gl_FragColor = vec4(vColor, a * vAlpha);
  #include <colorspace_fragment>
}
`

export function pointsMaterial(
  vertexShader: string,
  uniforms: Record<string, { value: unknown }>,
  additive: boolean,
  fragmentShader: string = POINT_FRAGMENT,
) {
  return new ShaderMaterial({
    uniforms,
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    blending: additive ? AdditiveBlending : NormalBlending,
  })
}

/** Colour identities in the theme now shown. "you" is its primary, "them" its accent. */
const readPalettes = () => ({
  you: { a: shade('--you', '#ff6a1a'), b: shade('--you-mid', '#ff9a4a'), rim: shade('--you-rim', '#ffd6b8') },
  them: { a: shade('--them-lo', '#e9a23e'), b: shade('--them', '#ffc46b'), rim: shade('--them-hi', '#fff1d9') },
  // Group calls: members 3 to 8.
  m3: { a: shade('--m3', '#e8456b'), b: shade('--m3-hi', '#ff8fa8'), rim: '#ffe0e8' },
  m4: { a: shade('--m4', '#a84fc4'), b: shade('--m4-hi', '#dba2ee'), rim: '#f6e4fb' },
  m5: { a: shade('--m5', '#2f74e0'), b: shade('--m5-hi', '#a9ccff'), rim: '#f4f6fa' },
  m6: { a: shade('--m6', '#338a41'), b: shade('--m6-hi', '#a8dfb0'), rim: '#f4f6fa' },
  m7: { a: shade('--m7', '#8a7a12'), b: shade('--m7-hi', '#e0d27a'), rim: '#f4f6fa' },
  m8: { a: shade('--m8', '#64748b'), b: shade('--m8-hi', '#b8c4d4'), rim: '#f4f6fa' },
  idle: { a: shade('--you', '#ff6a1a'), b: shade('--them', '#ffc46b'), rim: shade('--paper', '#fbf1e8') },
  thinking: { a: shade('--think-a', '#ff7d33'), b: shade('--think-b', '#ffe0a8'), rim: '#ffffff' },
})

type Palettes = ReturnType<typeof readPalettes>
export type PaletteName = keyof Palettes

// The orb reads these every frame, so they are worked out once per theme.
let shown: { key: string; palettes: Palettes } | null = null
function current(): Palettes {
  const key = paletteKey()
  if (shown?.key !== key) shown = { key, palettes: readPalettes() }
  return shown.palettes
}

export const PALETTES: Readonly<Palettes> = {
  get you() { return current().you },
  get them() { return current().them },
  get m3() { return current().m3 },
  get m4() { return current().m4 },
  get m5() { return current().m5 },
  get m6() { return current().m6 },
  get m7() { return current().m7 },
  get m8() { return current().m8 },
  get idle() { return current().idle },
  get thinking() { return current().thinking },
}
