import * as THREE from 'three';

export interface SharedEngineUniforms {
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyZenith: { value: THREE.Color };
  uSkyHorizon: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uGIIntensity: { value: number };
  uCloudCover: { value: number };
  uWindStrength: { value: number };
  uSeason: { value: number };
  uDebugMode: { value: number };
  uShowTileGrid: { value: number };
  uTileSize: { value: number };
  uWorldHalf: { value: number };
  uVoxelGITex: { value: THREE.Data3DTexture };
  uVoxelGIOrigin: { value: THREE.Vector3 };
  uVoxelGISize: { value: THREE.Vector3 };
}

/**
 * Shared GLSL utilities for Voxel GI sampling, drifting cloud shadows,
 * atmospheric aerial perspective, and engine debug visualizations.
 */
export const SHARED_GLSL_HELPERS = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uFogColor;
uniform float uGIIntensity;
uniform float uCloudCover;
uniform float uWindStrength;
uniform float uSeason;
uniform float uDebugMode;
uniform float uShowTileGrid;
uniform float uTileSize;
uniform float uWorldHalf;
uniform sampler3D uVoxelGITex;
uniform vec3 uVoxelGIOrigin;
uniform vec3 uVoxelGISize;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float vnoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbmCloud(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise2(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

/**
 * Drifting volumetric cumulus cloud shadows projected across meadows and canopies.
 */
float sampleCloudShadow(vec3 worldPos) {
  vec2 cloudUV = worldPos.xz * 0.00145 + vec2(uTime * 0.012, uTime * 0.006);
  // Shift by sun angle so cloud shadows align with overhead clouds
  cloudUV -= (uSunDir.xz / max(0.25, uSunDir.y)) * 0.14;
  float n = fbmCloud(cloudUV);
  float coverage = smoothstep(0.68 - uCloudCover * 0.42, 0.92 - uCloudCover * 0.34, n);
  return 1.0 - coverage * 0.42;
}

/**
 * Samples the 3D Voxel Global Illumination & Canopy Light Filtering volume.
 * Returns vec4(indirectBounceRGB, canopySunTransmittance).
 */
vec4 sampleVoxelGI(vec3 worldPos, vec3 worldNormal) {
  // Slight normal offset prevents self-shadow acne inside the voxel grid
  vec3 samplePos = worldPos + worldNormal * 2.2;
  vec3 uvw = (samplePos - uVoxelGIOrigin) / uVoxelGISize;

  // Smooth fade near the edges of the active GI clipmap volume
  vec3 edgeDist = min(uvw, 1.0 - uvw);
  float inside = smoothstep(0.0, 0.08, min(edgeDist.x, min(edgeDist.y, edgeDist.z)));

  vec4 giSample = texture(uVoxelGITex, clamp(uvw, 0.005, 0.995));
  // Fallback far-field GI approximation outside active clipmap
  float fallbackSky = mix(0.45, 0.95, clamp(worldNormal.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 fallbackBounce = mix(vec3(0.14, 0.24, 0.08), vec3(0.32, 0.46, 0.18), fallbackSky);
  vec4 fallbackGI = vec4(fallbackBounce, 0.88);

  return mix(fallbackGI, giSample, inside);
}

/**
 * Physically inspired Rayleigh + Mie aerial perspective matching Chlorophyll Engine vistas.
 */
vec3 applyAerialPerspective(vec3 color, vec3 worldPos, vec3 camPos) {
  vec3 toFrag = worldPos - camPos;
  float dist = length(toFrag);
  vec3 viewDir = toFrag / max(dist, 0.0001);

  float heightFade = exp(-max(worldPos.y - 25.0, 0.0) * 0.0022);
  float fogAmount = 1.0 - exp(-dist * 0.00044 * (0.72 + 0.38 * heightFade));
  fogAmount = clamp(fogAmount, 0.0, 0.88);

  float sunAlign = max(dot(viewDir, uSunDir), 0.0);
  vec3 mieGlow = uSunColor * pow(sunAlign, 6.0) * 0.28;
  vec3 hazeColor = mix(uFogColor, uSkyHorizon + mieGlow, clamp(fogAmount * 0.65 + pow(sunAlign, 3.0) * 0.35, 0.0, 1.0));

  return mix(color, hazeColor, fogAmount);
}

/**
 * Optional world-space spatial tile grid lines for visualizing Chlorophyll's tile streaming boundaries.
 */
vec3 applyTileGridOverlay(vec3 color, vec3 worldPos) {
  if (uShowTileGrid < 0.5 && abs(uDebugMode - 2.0) > 0.1) return color;
  vec2 tileCoord = (worldPos.xz + uWorldHalf) / uTileSize;
  vec2 grid = abs(fract(tileCoord - 0.5) - 0.5) / fwidth(tileCoord);
  float line = 1.0 - min(min(grid.x, grid.y), 1.0);
  return mix(color, vec3(0.95, 0.98, 0.55), line * 0.52);
}
`;
