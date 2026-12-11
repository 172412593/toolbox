import * as THREE from 'three'
import type { PetShaderMode } from '../../../../shared/types'

const GENSHIN_VERTEX_SHADER = /* glsl */ `
#include <common>
#include <uv_pars_vertex>
#include <skinning_pars_vertex>

uniform bool uIsOutline;
uniform float uOutlineWidth;

varying vec2 vTexUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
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

  vWorldPos = worldPos.xyz;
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
uniform float uIsUnlitSource;
uniform int uStyleMode;
uniform float uTime;

varying vec2 vTexUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;
varying vec3 vViewDir;
varying float vFresnel;

const vec3 DEFAULT_COLOR = vec3(0.85, 0.85, 0.90);

vec3 linearToSrgb(vec3 lin) {
  vec3 c = max(lin, vec3(0.0));
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

vec3 applySaturation(vec3 col, float sat) {
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  return mix(vec3(lum), col, sat);
}

vec3 genshinShade(vec3 baseColor, float ndotl, float fresnel) {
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
    if (uStyleMode == 4) {
      float wave = 0.5 + 0.5 * sin(vWorldPos.y * 6.0 - uTime * 2.8 + vWorldPos.x * 2.5);
      vec3 holoOutline = mix(vec3(0.16, 0.88, 1.0), vec3(0.84, 0.44, 1.0), wave);
      gl_FragColor = vec4(holoOutline, 1.0);
      return;
    }
    gl_FragColor = vec4(uOutlineColor, 1.0);
    return;
  }

  vec3 baseColor = uHasMap
    ? (uLinearMap ? linearToSrgb(texColor.rgb) : texColor.rgb)
    : DEFAULT_COLOR;
  vec3 norm = normalize(vWorldNormal);
  vec3 lDir = normalize(uLightDir);
  vec3 vDir = normalize(vViewDir);
  float ndotl = max(dot(norm, lDir), 0.0);

  vec3 result = baseColor;

  if (uStyleMode == 0) {
    // 0: Genshin Toon (preserves clean hand-painted shading for KHR_materials_unlit anime GLBs)
    if (uIsUnlitSource > 0.5) {
      float softRim = smoothstep(0.35, 0.90, pow(vFresnel, 2.8));
      result = baseColor + vec3(0.76, 0.86, 1.0) * softRim * 0.06;
      result = applySaturation(result, 1.03);
    } else {
      vec3 shadedColor = genshinShade(baseColor, ndotl, vFresnel);
      vec3 specular = stylizedSpecular(norm, lDir, vDir);
      result = shadedColor + specular + baseColor * 0.07;
      result = applySaturation(result, 1.10);
    }
  } else if (uStyleMode == 1) {
    // 1: Anime Soft Illustration (warm pastel flat shading, zero plastic glare)
    float softRim = smoothstep(0.28, 0.85, pow(vFresnel, 2.6));
    if (uIsUnlitSource > 0.5) {
      vec3 warmLift = baseColor * vec3(1.03, 1.01, 0.99);
      result = mix(baseColor, warmLift, 0.45) + vec3(1.0, 0.95, 0.98) * softRim * 0.16;
      result = applySaturation(result, 1.04);
    } else {
      float lit = smoothstep(0.16, 0.58, ndotl);
      vec3 shadowCol = baseColor * vec3(0.92, 0.88, 0.97) * (uIsFace > 0.5 ? 0.92 : 0.83);
      vec3 litCol = baseColor * vec3(1.03, 1.01, 0.99) * 1.04;
      result = mix(shadowCol, litCol, lit) + vec3(1.0, 0.94, 0.97) * softRim * (uIsFace > 0.5 ? 0.14 : 0.26);
      result = applySaturation(result, 1.06);
    }
  } else if (uStyleMode == 2) {
    // 2: Sunset Glow (golden-hour warm sunlight & peach-amber backlight rim)
    vec3 sunDir = normalize(vec3(0.74, 0.42, 0.52));
    float sunNdotl = max(dot(norm, sunDir), 0.0);
    float rim = smoothstep(0.18, 0.78, pow(vFresnel, 2.15));
    vec3 sunsetRim = vec3(1.0, 0.66, 0.38);
    if (uIsUnlitSource > 0.5) {
      vec3 grade = mix(vec3(0.91, 0.82, 0.92), vec3(1.09, 0.99, 0.88), smoothstep(0.06, 0.72, sunNdotl));
      result = baseColor * grade + sunsetRim * rim * (uIsFace > 0.5 ? 0.22 : 0.40);
      result = applySaturation(result, 1.08);
    } else {
      vec3 shadowCol = baseColor * vec3(0.84, 0.68, 0.80) * (uIsFace > 0.5 ? 0.86 : 0.72);
      vec3 midCol = baseColor * vec3(1.02, 0.93, 0.88) * 0.96;
      vec3 hiCol = baseColor * vec3(1.14, 1.01, 0.86) * 1.06;
      float sEdge = smoothstep(0.16, 0.34, sunNdotl);
      float hEdge = smoothstep(0.62, 0.82, sunNdotl);
      result = mix(shadowCol, midCol, sEdge);
      result = mix(result, hiCol, hEdge);
      result += sunsetRim * rim * (uIsFace > 0.5 ? 0.24 : 0.54);
      if (uIsFace <= 0.5) {
        vec3 halfSun = normalize(sunDir + vDir);
        float sp = pow(max(dot(norm, halfSun), 0.0), 48.0);
        result += vec3(1.0, 0.88, 0.72) * smoothstep(0.35, 0.60, sp) * 0.16;
      }
      result = applySaturation(result, 1.12);
    }
  } else if (uStyleMode == 3) {
    // 3: Porcelain Figure (collectible PVC / Nendoroid studio wrap + smooth lacquer sheen)
    vec3 studioDir = normalize(vec3(0.42, 0.78, 0.58));
    float wrap = clamp((dot(norm, studioDir) + 0.58) / 1.58, 0.0, 1.0);
    float smoothWrap = smoothstep(0.0, 1.0, wrap);
    float shadowDepth = uIsUnlitSource > 0.5 ? (uIsFace > 0.5 ? 0.90 : 0.82) : (uIsFace > 0.5 ? 0.86 : 0.74);
    vec3 shaded = mix(baseColor * vec3(0.88, 0.90, 0.97) * shadowDepth, baseColor * vec3(1.04, 1.03, 1.02), smoothWrap);
    vec3 halfStudio = normalize(studioDir + vDir);
    float coat = pow(max(dot(norm, halfStudio), 0.0), 42.0);
    float coatWeight = uIsFace > 0.5 ? 0.09 : 0.34;
    float rimSheen = smoothstep(0.25, 0.88, pow(vFresnel, 2.9)) * (uIsFace > 0.5 ? 0.14 : 0.28);
    result = shaded + vec3(1.0, 0.99, 0.98) * (coat * coatWeight + rimSheen);
    result = applySaturation(result, 1.05);
  } else {
    // 4: Cyber Holo (animated cyan-magenta Fresnel aura + delicate holographic scanlines)
    float shade = uIsUnlitSource > 0.5 ? 0.96 : mix(0.76, 1.06, smoothstep(0.12, 0.82, ndotl));
    vec3 holoBase = baseColor * vec3(0.93, 1.00, 1.07) * shade;
    float scanAmp = uIsFace > 0.5 ? 0.018 : 0.042;
    float scan = (1.0 - scanAmp) + scanAmp * sin(vWorldPos.y * 135.0 - uTime * 4.5);
    float wave = 0.5 + 0.5 * sin(vWorldPos.y * 5.8 - uTime * 2.6 + vWorldPos.x * 2.5);
    vec3 holoRimCol = mix(vec3(0.16, 0.92, 1.0), vec3(0.86, 0.42, 1.0), wave);
    float holoRim = smoothstep(0.14, 0.82, pow(vFresnel, 1.95));
    vec3 halfDir = normalize(lDir + vDir);
    float glint = pow(max(dot(norm, halfDir), 0.0), 56.0) * (uIsFace > 0.5 ? 0.06 : 0.22);
    result = holoBase * scan + holoRimCol * holoRim * (uIsFace > 0.5 ? 0.34 : 0.72) + vec3(0.55, 0.96, 1.0) * glint;
    result = applySaturation(result, 1.12);
  }

  gl_FragColor = vec4(clamp(result, 0.0, 1.0), texColor.a);
}
`

export function isStylizedShaderMode(mode: PetShaderMode): boolean {
  return mode !== 'standard'
}

export function shaderModeToStyleIndex(mode: PetShaderMode): number {
  switch (mode) {
    case 'anime-soft':
      return 1
    case 'sunset-glow':
      return 2
    case 'porcelain':
      return 3
    case 'cyber-holo':
      return 4
    case 'toon':
    default:
      return 0
  }
}

export function applyShaderStyleToMaterial(
  mat: THREE.ShaderMaterial,
  mode: PetShaderMode,
  options?: { isFace?: boolean; isUnlitSource?: boolean }
): void {
  if (!mat.uniforms) return
  if (mat.uniforms.uStyleMode) {
    mat.uniforms.uStyleMode.value = shaderModeToStyleIndex(mode)
  }
  if (options?.isFace !== undefined && mat.uniforms.uIsFace) {
    mat.uniforms.uIsFace.value = options.isFace ? 1.0 : 0.0
  }
  if (options?.isUnlitSource !== undefined && mat.uniforms.uIsUnlitSource) {
    mat.uniforms.uIsUnlitSource.value = options.isUnlitSource ? 1.0 : 0.0
  }
}

export function applyShaderStyleToOutline(
  outlineMat: THREE.ShaderMaterial,
  mode: PetShaderMode,
  options: { userScale: number; baseWidth: number; isUnlitSource?: boolean }
): boolean {
  const { userScale, baseWidth, isUnlitSource = false } = options
  if (mode === 'standard' || mode === 'porcelain') {
    return false
  }

  const styleIdx = shaderModeToStyleIndex(mode)
  if (outlineMat.uniforms?.uStyleMode) {
    outlineMat.uniforms.uStyleMode.value = styleIdx
  }

  let widthFactor = 1.0
  let r = 0.16
  let g = 0.13
  let b = 0.16

  if (mode === 'toon') {
    if (isUnlitSource) {
      widthFactor = 0.62
      r = 0.17
      g = 0.2
      b = 0.33
    }
  } else if (mode === 'anime-soft') {
    widthFactor = 0.58
    r = 0.24
    g = 0.2
    b = 0.29
  } else if (mode === 'sunset-glow') {
    widthFactor = 0.66
    r = 0.32
    g = 0.16
    b = 0.2
  } else if (mode === 'cyber-holo') {
    widthFactor = 0.72
    r = 0.18
    g = 0.86
    b = 1.0
  }

  if (outlineMat.uniforms?.uOutlineWidth) {
    outlineMat.uniforms.uOutlineWidth.value = baseWidth * widthFactor * userScale
  }
  if (outlineMat.uniforms?.uOutlineColor) {
    ;(outlineMat.uniforms.uOutlineColor.value as THREE.Color).setRGB(r, g, b)
  }
  return true
}

export function createGenshinToonMaterial(
  diffuseMap: THREE.Texture | null,
  options?: {
    isOutline?: boolean
    outlineWidth?: number
    isFace?: boolean
    isFacialOverlay?: boolean
    isUnlitSource?: boolean
    shaderMode?: PetShaderMode
  }
): THREE.ShaderMaterial {
  const isOutline = Boolean(options?.isOutline)
  const outlineWidth = options?.outlineWidth ?? 0.0045
  const isFace = Boolean(options?.isFace)
  const isFacialOverlay = Boolean(options?.isFacialOverlay)
  const isUnlitSource = Boolean(options?.isUnlitSource)
  const styleMode = shaderModeToStyleIndex(options?.shaderMode ?? 'toon')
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
      uIsFace: { value: isFace ? 1.0 : 0.0 },
      uIsUnlitSource: { value: isUnlitSource ? 1.0 : 0.0 },
      uStyleMode: { value: styleMode },
      uTime: { value: 0.0 }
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
    name.includes('brow') ||
    name.includes('skin')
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
