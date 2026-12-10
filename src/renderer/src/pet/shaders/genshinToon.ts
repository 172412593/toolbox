import * as THREE from 'three'

const GENSHIN_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <uv_pars_vertex>
#include <skinning_pars_vertex>

uniform bool uIsOutline;
uniform float uOutlineWidth;

varying vec2 vTexUv;
varying vec3 vWorldNormal;
varying vec3 vViewDir;
varying float vFresnel;

void main() {
  #ifdef USE_UV
    vTexUv = uv;
  #else
    vTexUv = vec2(0.0);
  #endif

  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>

  vec4 worldPos = modelMatrix * vec4(transformed, 1.0);
  vec3 worldNormal = normalize(mat3(modelMatrix) * objectNormal);

  if (uIsOutline) {
    worldPos.xyz += worldNormal * uOutlineWidth;
  }

  vWorldNormal = worldNormal;
  vViewDir = normalize(cameraPosition - worldPos.xyz);
  vFresnel = clamp(1.0 - max(dot(worldNormal, vViewDir), 0.0), 0.0, 1.0);

  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`

const GENSHIN_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uMap;
uniform bool uHasMap;
uniform bool uLinearMap;
uniform bool uIsOutline;
uniform vec3 uOutlineColor;
uniform vec3 uLightDir;
uniform float uRimPower;
uniform vec3 uRimColor;
uniform float uShadowThreshold;
uniform float uMidThreshold;
uniform float uHighlightThreshold;
uniform float uSpecularScale;
uniform float uIsFace;

varying vec2 vTexUv;
varying vec3 vWorldNormal;
varying vec3 vViewDir;
varying float vFresnel;

const vec3 DEFAULT_COLOR = vec3(0.85, 0.85, 0.90);

vec3 linearToSrgb(vec3 lin) {
  vec3 c = max(lin, vec3(0.0));
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

vec3 genshinShade(vec3 baseColor, float ndotl, float fresnel) {
  // Cool anime shadow tint matching manbo-pet, with cleaner skin shadow on face
  vec3 shadowColor = uIsFace > 0.5
    ? baseColor * vec3(0.82, 0.80, 0.90) * 0.78
    : baseColor * vec3(0.64, 0.68, 0.84) * 0.60;
  vec3 midColor = uIsFace > 0.5 ? baseColor * 0.93 : baseColor * 0.86;
  vec3 highlightColor = uIsFace > 0.5
    ? baseColor * vec3(1.04, 1.02, 1.00) * 1.05
    : baseColor * vec3(1.08, 1.04, 1.00) * 1.12;

  float shadowEdge = smoothstep(uShadowThreshold - 0.06, uShadowThreshold + 0.06, ndotl);
  float midEdge = smoothstep(uMidThreshold - 0.06, uMidThreshold + 0.06, ndotl);
  float highlightEdge = smoothstep(uHighlightThreshold - 0.06, uHighlightThreshold + 0.06, ndotl);

  vec3 result = mix(shadowColor, midColor, shadowEdge);
  result = mix(result, highlightColor, highlightEdge * midEdge);

  float rimIntensity = pow(fresnel, uRimPower);
  rimIntensity = smoothstep(0.22, 0.80, rimIntensity);
  float rimScale = uIsFace > 0.5 ? 0.22 : 0.45;
  result += uRimColor * rimIntensity * rimScale;

  return result;
}

vec3 stylizedSpecular(vec3 normal, vec3 lightDir, vec3 viewDir) {
  if (uSpecularScale <= 0.001) return vec3(0.0);
  vec3 halfDir = normalize(lightDir + viewDir);
  float nh = max(dot(normal, halfDir), 0.0);
  float specIntensity = pow(nh, 64.0);
  specIntensity = smoothstep(0.30, 0.50, specIntensity);
  return vec3(specIntensity * uSpecularScale);
}

void main() {
  vec4 texColor = uHasMap ? texture2D(uMap, vTexUv) : vec4(DEFAULT_COLOR, 1.0);
  if (texColor.a < 0.04) {
    discard;
  }

  if (uIsOutline) {
    gl_FragColor = vec4(uOutlineColor, 1.0);
    return;
  }

  vec3 sampledRgb = uHasMap
    ? (uLinearMap ? linearToSrgb(texColor.rgb) : texColor.rgb)
    : DEFAULT_COLOR;
  vec3 baseColor = sampledRgb;
  vec3 norm = normalize(vWorldNormal);
  vec3 lDir = normalize(uLightDir);
  vec3 vDir = normalize(vViewDir);
  float ndotl = max(dot(norm, lDir), 0.0);

  vec3 shadedColor = genshinShade(baseColor, ndotl, vFresnel);
  vec3 specular = stylizedSpecular(norm, lDir, vDir);
  vec3 result = shadedColor + specular + baseColor * 0.07;

  // Subtle saturation lift matching manbo-pet Genshin color grading
  float luminance = dot(result, vec3(0.299, 0.587, 0.114));
  result = mix(vec3(luminance), result, 1.10);

  gl_FragColor = vec4(clamp(result, 0.0, 1.0), texColor.a);
}
`

export function createGenshinToonMaterial(
  diffuseMap: THREE.Texture | null,
  options?: { isOutline?: boolean; outlineWidth?: number; isFace?: boolean; isFacialOverlay?: boolean }
): THREE.ShaderMaterial {
  const isOutline = Boolean(options?.isOutline)
  const outlineWidth = options?.outlineWidth ?? 0.0045
  const isFace = Boolean(options?.isFace)
  const isFacialOverlay = Boolean(options?.isFacialOverlay)
  const isLinearMap = Boolean(diffuseMap && diffuseMap.colorSpace === THREE.SRGBColorSpace)

  return new THREE.ShaderMaterial({
    vertexShader: GENSHIN_VERTEX_SHADER,
    fragmentShader: GENSHIN_FRAGMENT_SHADER,
    defines: {
      USE_UV: ''
    },
    uniforms: {
      uMap: { value: diffuseMap },
      uHasMap: { value: Boolean(diffuseMap) },
      uLinearMap: { value: isLinearMap },
      uIsOutline: { value: isOutline },
      uOutlineWidth: { value: outlineWidth },
      uOutlineColor: { value: new THREE.Color(0.16, 0.13, 0.16) },
      uLightDir: { value: new THREE.Vector3(0.45, 0.85, 0.45).normalize() },
      uRimPower: { value: 2.5 },
      uRimColor: { value: new THREE.Color(0.62, 0.72, 0.92) },
      uShadowThreshold: { value: 0.25 },
      uMidThreshold: { value: 0.55 },
      uHighlightThreshold: { value: 0.85 },
      uSpecularScale: { value: isFace ? 0.0 : 0.34 },
      uIsFace: { value: isFace ? 1.0 : 0.0 }
    },
    side: isOutline ? THREE.BackSide : THREE.FrontSide,
    depthWrite: !isOutline && !isFacialOverlay,
    depthTest: true,
    transparent: !isOutline && isFacialOverlay
  })
}

export function isFaceMaterialName(materialName?: string): boolean {
  const name = String(materialName || '').toLowerCase()
  return (
    name.includes('face') ||
    name.includes('eye') ||
    name.includes('mayu') ||
    name.includes('mouth') ||
    name.includes('lash') ||
    name.includes('brow')
  )
}

export function createStandardPetMaterial(
  diffuseMap: THREE.Texture | null,
  options?: { isFacialOverlay?: boolean }
): THREE.MeshStandardMaterial {
  const isFacialOverlay = Boolean(options?.isFacialOverlay)
  return new THREE.MeshStandardMaterial({
    map: diffuseMap,
    color: diffuseMap ? 0xffffff : 0xd8d8e0,
    roughness: 0.72,
    metalness: 0.04,
    alphaTest: isFacialOverlay ? 0.04 : 0.12,
    transparent: isFacialOverlay,
    depthWrite: !isFacialOverlay,
    side: THREE.FrontSide
  })
}

/** Skip inverted-hull outlines on flat facial overlay stickers (eyes / brows / mouth) */
export function shouldSkipOutlineForMaterial(materialName?: string): boolean {
  const name = String(materialName || '').toLowerCase()
  return (
    name.includes('eye') ||
    name.includes('mayu') ||
    name.includes('mouth') ||
    name.includes('lash') ||
    name.includes('brow')
  )
}
